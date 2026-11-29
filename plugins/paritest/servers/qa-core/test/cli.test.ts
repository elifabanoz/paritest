import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { tempDir } from './helpers.js';

const specs = path.join(import.meta.dirname, '..', '..', '..', '..', '..', 'examples', 'specs');
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

describe('paritest CLI', () => {
  it('validates specs', () => {
    expect(runCli(['validate', path.join(specs, 'login.yaml')])).toMatchObject({ code: 0, out: [expect.stringContaining('valid (login-valid-credentials v1)')] });
    const t = tempDir();
    cleanups.push(t.cleanup);
    const bad = path.join(t.dir, 'bad.yaml');
    writeFileSync(bad, 'id: X\n');
    const r = runCli(['validate', bad]);
    expect(r.code).toBe(1);
    expect(r.err[0]).toMatch(/bad\.yaml: invalid/);
  });

  it('exports iOS Maestro flows with the iOS overrides and the bundle id', () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const r = runCli(['export-maestro', '--platform', 'ios', '--app-id', 'com.paritest.demo', '--out', t.dir, path.join(specs, 'login.yaml'), path.join(specs, 'paywall.yaml')]);
    expect(r.code).toBe(0);
    expect(r.out.map((f) => path.basename(f))).toEqual(['login-valid-credentials.yaml', 'paywall-parity.yaml']);
    expect(readFileSync(r.out[0]!, 'utf8')).toContain('appId: com.paritest.demo');
  });

  it('refuses bad arguments with usage', () => {
    expect(runCli([]).code).toBe(2);
    expect(runCli(['export-maestro', '--out', 'x', path.join(specs, 'login.yaml')]).err[0]).toMatch(/--platform/);
  });

  it('runs from the bundle', () => {
    const cli = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
    const r = spawnSync(process.execPath, [cli, 'validate', path.join(specs, 'restore.yaml')], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('valid (restore-purchases v1)');
  });
});
