import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveProjectDir } from '../src/context.js';
import { isSupportedNodeVersion, nodeVersionError } from '../src/node-version.js';
import { createServer } from '../src/server.js';
import { isSqliteExperimentalWarning, installSqliteWarningFilter } from '../src/sqlite-warning.js';
import { fixture, tempDir, testContext } from './helpers.js';

const EXPECTED_TOOLS = [
  'device_lease', 'device_list', 'device_release', 'diff_annotate', 'driver_call', 'driver_capture', 'driver_tools',
  'evidence_attach', 'evidence_list', 'finding_create', 'flake_score', 'observe', 'parity_diff', 'replay_export', 'replay_run', 'report_render', 'run_create', 'run_finish', 'run_import', 'run_status',
  'spec_get', 'spec_list', 'spec_save', 'spec_validate', 'step_record', 'verdict_set',
];

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function connectedClient() {
  const t = testContext();
  const server = createServer(t.ctx);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  cleanups.push(t.cleanup, () => client.close());
  return { client, ctx: t.ctx };
}

const body = (r: Awaited<ReturnType<Client['callTool']>>) =>
  JSON.parse((r.content as { type: string; text: string }[])[0]!.text) as Record<string, any>;

describe('MCP server', () => {
  it('lists every qa-core tool', async () => {
    const { client } = await connectedClient();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(EXPECTED_TOOLS);
  });

  it('validates a spec over MCP without touching the disk', async () => {
    const { client, ctx } = await connectedClient();
    const r = await client.callTool({ name: 'spec_validate', arguments: { yaml: fixture('paywall-monthly.yaml') } });
    expect(r.isError).toBeFalsy();
    expect(body(r)).toMatchObject({ valid: true, specId: 'paywall-monthly-purchase', errors: [] });
    expect(existsSync(ctx.dataDir)).toBe(false);
  });

  it('returns run_create failures as tool errors', async () => {
    const { client } = await connectedClient();
    const r = await client.callTool({ name: 'run_create', arguments: { specIds: ['ghost'], platforms: ['web'] } });
    expect(r.isError).toBe(true);
    expect(body(r).error).toMatch(/unknown spec ids: ghost/);
  });

  it('rejects malformed platforms at the input schema', async () => {
    const { client } = await connectedClient();
    const r = await client.callTool({ name: 'run_create', arguments: { specIds: ['login'], platforms: ['Web Browser'] } });
    expect(r.isError).toBe(true);
  });

  it('creates a run over MCP with mode defaulting to agentic', async () => {
    const { client, ctx } = await connectedClient();
    ctx.repos().specs.upsert({ id: 'login', title: 'Login', version: 1, hash: 'h', yaml: 'y', platforms: ['web'], tags: [], updatedAt: 'now' });
    const r = await client.callTool({ name: 'run_create', arguments: { specIds: ['login'], platforms: ['web'] } });
    expect(r.isError).toBeFalsy();
    expect(body(r)).toMatchObject({ mode: 'agentic', status: 'created', targets: [{ specId: 'login', platform: 'web' }] });
    expect(r.structuredContent).toMatchObject({ mode: 'agentic' });
  });
});

describe('project dir resolution', () => {
  it('prefers PARITEST_PROJECT_DIR, then CLAUDE_PROJECT_DIR, then cwd, ignoring unexpanded placeholders', () => {
    const cwd = path.resolve('/work');
    expect(resolveProjectDir({ PARITEST_PROJECT_DIR: '/a', CLAUDE_PROJECT_DIR: '/b' }, cwd)).toEqual({ projectDir: path.resolve('/a'), source: 'PARITEST_PROJECT_DIR' });
    expect(resolveProjectDir({ PARITEST_PROJECT_DIR: '${CLAUDE_PROJECT_DIR}', CLAUDE_PROJECT_DIR: '/b' }, cwd)).toEqual({ projectDir: path.resolve('/b'), source: 'CLAUDE_PROJECT_DIR' });
    expect(resolveProjectDir({ PARITEST_PROJECT_DIR: '' }, cwd)).toEqual({ projectDir: cwd, source: 'cwd' });
  });
});

describe('node version gate', () => {
  it('requires Node >= 22.13', () => {
    expect(isSupportedNodeVersion('22.13.0')).toBe(true);
    expect(isSupportedNodeVersion('v22.16.0')).toBe(true);
    expect(isSupportedNodeVersion('24.1.0')).toBe(true);
    expect(isSupportedNodeVersion('22.12.9')).toBe(false);
    expect(isSupportedNodeVersion('20.18.0')).toBe(false);
    expect(nodeVersionError('20.18.0')).toMatch(/requires Node.js >= 22.13.0 \(found 20.18.0\)/);
  });
});

describe('sqlite warning filter', () => {
  it('matches only the node:sqlite experimental warning', () => {
    const msg = 'SQLite is an experimental feature and might change at any time';
    expect(isSqliteExperimentalWarning(msg, 'ExperimentalWarning')).toBe(true);
    expect(isSqliteExperimentalWarning(msg, { type: 'ExperimentalWarning' })).toBe(true);
    expect(isSqliteExperimentalWarning(msg, 'DeprecationWarning')).toBe(false);
    expect(isSqliteExperimentalWarning('WASI is an experimental feature', 'ExperimentalWarning')).toBe(false);
  });

  it('suppresses the sqlite warning but lets other warnings through', async () => {
    installSqliteWarningFilter();
    const seen: string[] = [];
    const onWarning = (w: Error) => seen.push(w.message);
    process.on('warning', onWarning);
    cleanups.push(() => void process.off('warning', onWarning));
    process.emitWarning('SQLite is an experimental feature and might change at any time', 'ExperimentalWarning');
    process.emitWarning('something else', 'ExperimentalWarning');
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual(['something else']);
  });
});

// End-to-end check of the committed bundle, exactly as Claude Code starts it.
const bundle = path.join(import.meta.dirname, '..', 'dist', 'index.js');
describe.runIf(existsSync(bundle))('dist bundle over stdio', () => {
  it('starts, lists tools and prints no ExperimentalWarning', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bundle],
      env: { ...(process.env as Record<string, string>), PARITEST_PROJECT_DIR: dir },
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    const client = new Client({ name: 'bundle-test', version: '0.0.0' });
    await client.connect(transport);
    cleanups.push(() => client.close());

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(EXPECTED_TOOLS);
    // run_create opens the database, which loads node:sqlite.
    const r = await client.callTool({ name: 'run_create', arguments: { specIds: ['ghost'], platforms: ['web'] } });
    expect(body(r).error).toMatch(/unknown spec ids/);
    expect(existsSync(path.join(dir, '.paritest', 'paritest.db'))).toBe(true);
    expect(stderr).toContain(`projectDir=${dir} (from PARITEST_PROJECT_DIR)`);
    expect(stderr).not.toMatch(/ExperimentalWarning/);
  });

  it('keeps other process warnings visible after the filter is installed', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const script = [
      "const { pathToFileURL } = await import('node:url');",
      'await import(pathToFileURL(process.argv[1]).href);',
      "process.emitWarning('other experimental thing', 'ExperimentalWarning');",
      "process.emitWarning('SQLite is an experimental feature and might change at any time', 'ExperimentalWarning');",
      'setTimeout(() => process.exit(0), 200);',
    ].join('\n');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, bundle], {
      env: { ...process.env, PARITEST_PROJECT_DIR: dir },
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(r.stderr).toContain('other experimental thing');
    expect(r.stderr).not.toContain('SQLite is an experimental feature');
  });
});

describe('spec_save over MCP', () => {
  it('writes specs given as YAML text to .paritest/specs', async () => {
    const { client, ctx } = await connectedClient();
    const r = await client.callTool({ name: 'spec_save', arguments: { yaml: fixture('paywall-monthly.yaml') } });
    const file = path.join(ctx.dataDir, 'specs', 'paywall-monthly-purchase.yaml');
    expect(body(r)).toMatchObject({ status: 'created', file });
    expect(existsSync(file)).toBe(true);
    const again = await client.callTool({ name: 'spec_save', arguments: { yaml: fixture('paywall-monthly.yaml') } });
    expect(body(again).file).toBeUndefined();
  });
});
