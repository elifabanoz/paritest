import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqlDatabase } from '../src/db/driver.js';
import { migrate, schemaVersion } from '../src/db/migrate.js';
import { createRepositories } from '../src/db/repositories.js';
import { LATEST_SCHEMA_VERSION } from '../src/db/schema.js';
import { tempDir } from './helpers.js';

const open: { db: SqlDatabase; cleanup: () => void }[] = [];
function freshDb(): SqlDatabase {
  const t = tempDir();
  const db = openDatabase(path.join(t.dir, 'paritest.db'));
  open.push({ db, cleanup: t.cleanup });
  return db;
}
afterEach(() => {
  for (const o of open.splice(0)) {
    o.db.close();
    o.cleanup();
  }
});

function seedRun(db: SqlDatabase, runId = 'run_1') {
  db.run("INSERT INTO runs (id, created_at, mode, spec_ids, platforms) VALUES (?, 'now', 'agentic', '[]', '[]')", [runId]);
}

describe('database driver', () => {
  it('enables WAL, busy_timeout and foreign keys', () => {
    const db = freshDb();
    expect(db.pragma('journal_mode')).toBe('wal');
    expect(db.pragma('busy_timeout')).toBe(5000);
    expect(db.pragma('foreign_keys')).toBe(1);
  });

  it('rolls back a failed transaction, including nested savepoints', () => {
    const db = freshDb();
    db.exec('CREATE TABLE t (v INTEGER)');
    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO t VALUES (1)');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    db.transaction(() => {
      db.run('INSERT INTO t VALUES (2)');
      expect(() =>
        db.transaction(() => {
          db.run('INSERT INTO t VALUES (3)');
          throw new Error('inner');
        }),
      ).toThrow('inner');
    });
    expect(db.all<{ v: number }>('SELECT v FROM t').map((r) => r.v)).toEqual([2]);
  });

  it('lets a second connection write while the first is open (WAL + busy timeout)', () => {
    const t = tempDir();
    const file = path.join(t.dir, 'shared.db');
    const a = openDatabase(file);
    const b = openDatabase(file, { busyTimeoutMs: 2000 });
    open.push({ db: a, cleanup: () => {} }, { db: b, cleanup: t.cleanup });
    migrate(a);
    expect(migrate(b)).toEqual([]); // already migrated by a
    seedRun(a, 'run_a');
    seedRun(b, 'run_b');
    expect(a.all<{ id: string }>('SELECT id FROM runs ORDER BY id').map((r) => r.id)).toEqual(['run_a', 'run_b']);
  });
});

describe('migrations', () => {
  it('creates the full schema and is idempotent', () => {
    const db = freshDb();
    expect(migrate(db)).toEqual([1, 2, 3]);
    expect(schemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(migrate(db)).toEqual([]);
    const tables = db
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .map((r) => r.name);
    expect(tables).toEqual([
      'diffs', 'evidence', 'findings', 'flake_history', 'leases', 'observations',
      'runs', 'spec_versions', 'specs', 'steps', 'targets', 'verdicts',
    ]);
  });

  it('refuses a database from a newer qa-core', () => {
    const db = freshDb();
    db.exec('PRAGMA user_version = 99');
    expect(() => migrate(db)).toThrow(/newer than this qa-core/);
  });

  it('rejects a verdict without evidence at the database level', () => {
    const db = freshDb();
    migrate(db);
    seedRun(db);
    const insert = (evidence: string) =>
      db.run(
        "INSERT INTO verdicts (run_id, spec_id, platform, assertion_id, verdict, confidence, reasoning, evidence_ids, created_at) VALUES ('run_1', 's', 'web', 'a', 'pass', 0.9, 'r', ?, 'now')",
        [evidence],
      );
    expect(() => insert('[]')).toThrow(/CHECK constraint/);
    expect(() => insert('"ev_1"')).toThrow(/CHECK constraint/);
    expect(insert('["ev_1"]').changes).toBe(1);
  });

  it('allows only one active lease per device', () => {
    const db = freshDb();
    migrate(db);
    seedRun(db);
    const lease = (id: string, released: string | null = null) =>
      db.run(
        "INSERT INTO leases (id, run_id, platform, device_id, acquired_at, expires_at, released_at) VALUES (?, 'run_1', 'android', 'emulator-5554', 'now', 'later', ?)",
        [id, released],
      );
    lease('l1');
    expect(() => lease('l2')).toThrow(/UNIQUE constraint/);
    db.run("UPDATE leases SET released_at = 'now' WHERE id = 'l1'");
    expect(lease('l3').changes).toBe(1);
  });
});

describe('repositories', () => {
  it('round-trips specs and runs with targets', () => {
    const db = freshDb();
    migrate(db);
    const { specs, runs } = createRepositories(db);
    specs.upsert({ id: 'login', title: 'Login', version: 1, hash: 'h', yaml: 'y', platforms: ['web'], tags: ['smoke'], updatedAt: 'now' });
    specs.upsert({ id: 'login', title: 'Login v2', version: 2, hash: 'h2', yaml: 'y2', platforms: ['web', 'android'], tags: [], updatedAt: 'later' });
    expect(specs.get('login')).toMatchObject({ title: 'Login v2', version: 2, platforms: ['web', 'android'], tags: [] });

    runs.create(
      { id: 'run_1', createdAt: 'now', mode: 'agentic', status: 'created', specIds: ['login'], platforms: ['web'], finishedAt: null },
      [{ specId: 'login', platform: 'web', deviceId: null, status: 'queued' }],
    );
    expect(runs.get('run_1')).toMatchObject({ mode: 'agentic', specIds: ['login'], platforms: ['web'] });
    expect(runs.targets('run_1')).toEqual([{ runId: 'run_1', specId: 'login', platform: 'web', deviceId: null, status: 'queued' }]);
  });

  it('creates a run atomically: a bad target leaves no run behind', () => {
    const db = freshDb();
    migrate(db);
    const { runs } = createRepositories(db);
    expect(() =>
      runs.create(
        { id: 'run_x', createdAt: 'now', mode: 'agentic', status: 'created', specIds: ['ghost'], platforms: ['web'], finishedAt: null },
        [{ specId: 'ghost', platform: 'web', deviceId: null, status: 'queued' }],
      ),
    ).toThrow(/FOREIGN KEY/);
    expect(runs.get('run_x')).toBeUndefined();
  });
});
