import type { SqlDatabase } from './driver.js';
import { MIGRATIONS, type Migration } from './schema.js';

export function schemaVersion(db: SqlDatabase): number {
  return Number(db.pragma('user_version') ?? 0);
}

/** Applies pending migrations, each in its own transaction. Returns the versions applied. */
export function migrate(db: SqlDatabase, migrations: readonly Migration[] = MIGRATIONS): number[] {
  const applied: number[] = [];
  for (const m of migrations) {
    db.transaction(() => {
      // Re-read inside the write lock: another process may have migrated meanwhile.
      if (schemaVersion(db) >= m.version) return;
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
      applied.push(m.version);
    });
  }
  const latest = migrations.at(-1)?.version ?? 0;
  if (schemaVersion(db) > latest) {
    throw new Error(`Database schema v${schemaVersion(db)} is newer than this qa-core (v${latest}). Update the paritest plugin.`);
  }
  return applied;
}
