// Repository layer: the only place that writes SQL against the qa-core schema.
import type { SqlDatabase } from './driver.js';

export type RunMode = 'agentic' | 'replay' | 'explore';
export type RunStatus = 'created' | 'running' | 'finished' | 'error';
export type TargetStatus = 'queued' | 'running' | 'completed' | 'blocked' | 'error';

export interface SpecRecord {
  id: string;
  title: string;
  version: number;
  hash: string;
  yaml: string;
  platforms: string[];
  tags: string[];
  updatedAt: string;
}

export interface RunRecord {
  id: string;
  createdAt: string;
  mode: RunMode;
  status: RunStatus;
  specIds: string[];
  platforms: string[];
  finishedAt: string | null;
}

export interface TargetRecord {
  runId: string;
  specId: string;
  platform: string;
  deviceId: string | null;
  status: TargetStatus;
}

interface SpecRow {
  id: string;
  title: string;
  version: number;
  hash: string;
  yaml: string;
  platforms: string;
  tags: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  created_at: string;
  mode: RunMode;
  status: RunStatus;
  spec_ids: string;
  platforms: string;
  finished_at: string | null;
}

interface TargetRow {
  run_id: string;
  spec_id: string;
  platform: string;
  device_id: string | null;
  status: TargetStatus;
}

const toSpec = (r: SpecRow): SpecRecord => ({
  id: r.id,
  title: r.title,
  version: r.version,
  hash: r.hash,
  yaml: r.yaml,
  platforms: JSON.parse(r.platforms) as string[],
  tags: JSON.parse(r.tags) as string[],
  updatedAt: r.updated_at,
});

const toRun = (r: RunRow): RunRecord => ({
  id: r.id,
  createdAt: r.created_at,
  mode: r.mode,
  status: r.status,
  specIds: JSON.parse(r.spec_ids) as string[],
  platforms: JSON.parse(r.platforms) as string[],
  finishedAt: r.finished_at,
});

const toTarget = (r: TargetRow): TargetRecord => ({
  runId: r.run_id,
  specId: r.spec_id,
  platform: r.platform,
  deviceId: r.device_id,
  status: r.status,
});

export class SpecRepository {
  constructor(private readonly db: SqlDatabase) {}

  get(id: string): SpecRecord | undefined {
    const row = this.db.get<SpecRow>('SELECT * FROM specs WHERE id = ?', [id]);
    return row ? toSpec(row) : undefined;
  }

  getMany(ids: readonly string[]): SpecRecord[] {
    return ids.map((id) => this.get(id)).filter((s): s is SpecRecord => s !== undefined);
  }

  upsert(spec: SpecRecord): void {
    this.db.run(
      `INSERT INTO specs (id, title, version, hash, yaml, platforms, tags, updated_at)
       VALUES (:id, :title, :version, :hash, :yaml, :platforms, :tags, :updated_at)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title, version = excluded.version, hash = excluded.hash, yaml = excluded.yaml,
         platforms = excluded.platforms, tags = excluded.tags, updated_at = excluded.updated_at`,
      {
        id: spec.id,
        title: spec.title,
        version: spec.version,
        hash: spec.hash,
        yaml: spec.yaml,
        platforms: JSON.stringify(spec.platforms),
        tags: JSON.stringify(spec.tags),
        updated_at: spec.updatedAt,
      },
    );
  }
}

export class RunRepository {
  constructor(private readonly db: SqlDatabase) {}

  /** Inserts a run and its targets atomically. */
  create(run: RunRecord, targets: readonly Omit<TargetRecord, 'runId'>[]): void {
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO runs (id, created_at, mode, status, spec_ids, platforms, finished_at)
         VALUES (:id, :created_at, :mode, :status, :spec_ids, :platforms, :finished_at)`,
        {
          id: run.id,
          created_at: run.createdAt,
          mode: run.mode,
          status: run.status,
          spec_ids: JSON.stringify(run.specIds),
          platforms: JSON.stringify(run.platforms),
          finished_at: run.finishedAt,
        },
      );
      for (const t of targets) {
        this.db.run(
          'INSERT INTO targets (run_id, spec_id, platform, device_id, status) VALUES (?, ?, ?, ?, ?)',
          [run.id, t.specId, t.platform, t.deviceId, t.status],
        );
      }
    });
  }

  get(id: string): RunRecord | undefined {
    const row = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [id]);
    return row ? toRun(row) : undefined;
  }

  targets(runId: string): TargetRecord[] {
    return this.db
      .all<TargetRow>('SELECT * FROM targets WHERE run_id = ? ORDER BY spec_id, platform', [runId])
      .map(toTarget);
  }
}

export interface Repositories {
  specs: SpecRepository;
  runs: RunRepository;
}

export function createRepositories(db: SqlDatabase): Repositories {
  return { specs: new SpecRepository(db), runs: new RunRepository(db) };
}
