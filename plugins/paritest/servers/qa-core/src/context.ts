import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { openDatabase, type SqlDatabase } from './db/driver.js';
import { migrate } from './db/migrate.js';
import { createRepositories, type Repositories } from './db/repositories.js';

export type ProjectDirSource = 'PARITEST_PROJECT_DIR' | 'CLAUDE_PROJECT_DIR' | 'cwd';

export interface ResolvedProjectDir {
  projectDir: string;
  source: ProjectDirSource;
}

/** An env value that still contains an unexpanded ${VAR} placeholder is treated as unset. */
function usable(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '' && !/\$\{[^}]+\}/.test(value);
}

/** ${CLAUDE_PLUGIN_ROOT} as passed by .mcp.json, or the folder qa-core's bundle lives in (servers/qa-core/dist). */
export function resolvePluginRoot(env: NodeJS.ProcessEnv, bundleDir?: string): string | undefined {
  if (usable(env.PARITEST_PLUGIN_ROOT)) return path.resolve(env.PARITEST_PLUGIN_ROOT);
  if (usable(env.CLAUDE_PLUGIN_ROOT)) return path.resolve(env.CLAUDE_PLUGIN_ROOT);
  return bundleDir ? path.resolve(bundleDir, '..', '..', '..') : undefined;
}

export function resolveProjectDir(env: NodeJS.ProcessEnv, cwd: string): ResolvedProjectDir {
  if (usable(env.PARITEST_PROJECT_DIR)) return { projectDir: path.resolve(env.PARITEST_PROJECT_DIR), source: 'PARITEST_PROJECT_DIR' };
  if (usable(env.CLAUDE_PROJECT_DIR)) return { projectDir: path.resolve(env.CLAUDE_PROJECT_DIR), source: 'CLAUDE_PROJECT_DIR' };
  return { projectDir: path.resolve(cwd), source: 'cwd' };
}

export interface Context {
  readonly projectDir: string;
  /** <projectDir>/.paritest */
  readonly dataDir: string;
  /** The plugin folder (${CLAUDE_PLUGIN_ROOT}); its bundled demo specs may be read. */
  readonly pluginRoot: string | undefined;
  /** Opens (and migrates) the database on first use, so read-only tools never create files. */
  repos(): Repositories;
  db(): SqlDatabase;
  now(): Date;
  randomHex(bytes: number): string;
  log(message: string): void;
  close(): void;
}

export interface ContextOptions {
  projectDir: string;
  pluginRoot?: string | undefined;
  now?: () => Date;
  randomHex?: (bytes: number) => string;
  log?: (message: string) => void;
  /** Override the database file, e.g. ':memory:' in tests. */
  dbPath?: string;
}

export function createContext(options: ContextOptions): Context {
  const dataDir = path.join(options.projectDir, '.paritest');
  let database: SqlDatabase | undefined;
  let repositories: Repositories | undefined;
  const log = options.log ?? ((m: string) => process.stderr.write(`[qa-core] ${m}\n`));

  const db = (): SqlDatabase => {
    if (!database) {
      const file = options.dbPath ?? path.join(dataDir, 'paritest.db');
      if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
      database = openDatabase(file);
      const applied = migrate(database);
      if (applied.length > 0) log(`database ${file} migrated to v${applied.at(-1)}`);
    }
    return database;
  };

  return {
    projectDir: options.projectDir,
    dataDir,
    pluginRoot: options.pluginRoot,
    db,
    repos: () => (repositories ??= createRepositories(db())),
    now: options.now ?? (() => new Date()),
    randomHex: options.randomHex ?? ((bytes) => randomBytes(bytes).toString('hex')),
    log,
    close: () => {
      database?.close();
      database = undefined;
      repositories = undefined;
    },
  };
}
