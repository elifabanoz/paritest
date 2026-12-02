import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureBrowser, requiredFolders } from '../src/driver/browsers.js';
import { tempDir } from './helpers.js';

let t: { dir: string; cleanup: () => void };
const saved = process.env.PLAYWRIGHT_BROWSERS_PATH;
beforeEach(() => {
  t = tempDir();
  process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(t.dir, 'browsers');
});
afterEach(() => {
  if (saved === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
  else process.env.PLAYWRIGHT_BROWSERS_PATH = saved;
  t.cleanup();
});

/** A stand-in for `install-browser` that fails the first `failures` times, then installs. */
function flakyInstaller(failures: number) {
  const calls: string[][] = [];
  const run = async (_command: string, args: string[]) => {
    calls.push(args);
    if (calls.length <= failures) throw new Error('install-browser exited with 1: connect ETIMEDOUT 150.171.109.51:443');
    for (const f of requiredFolders('chromium')) {
      mkdirSync(path.join(process.env.PLAYWRIGHT_BROWSERS_PATH!, f), { recursive: true });
      writeFileSync(path.join(process.env.PLAYWRIGHT_BROWSERS_PATH!, f, 'INSTALLATION_COMPLETE'), '');
    }
  };
  return { run, calls };
}

describe('ensureBrowser', () => {
  it('retries a download that timed out and then succeeds', async () => {
    const { run, calls } = flakyInstaller(2);
    const slept: number[] = [];
    const logs: string[] = [];
    const r = await ensureBrowser('chromium', { binPath: 'cli.js', lockRoot: t.dir, run, sleep: async (ms) => void slept.push(ms), retryDelaysMs: [5, 15], log: (m) => logs.push(m) });
    expect(r).toBe('installed');
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual(['cli.js', 'install-browser', 'chromium', '--no-shell']);
    expect(slept).toEqual([5, 15]);
    expect(logs.filter((l) => l.includes('ETIMEDOUT') && l.includes('retrying'))).toHaveLength(2);
  });

  it('gives up after the last retry with the installer error', async () => {
    const { run, calls } = flakyInstaller(5);
    await expect(ensureBrowser('chromium', { binPath: 'cli.js', lockRoot: t.dir, run, sleep: async () => {}, retryDelaysMs: [1] })).rejects.toThrow(/ETIMEDOUT/);
    expect(calls).toHaveLength(2);
  });

  it('does not download a browser that is already there', async () => {
    const { run } = flakyInstaller(0);
    await ensureBrowser('chromium', { lockRoot: t.dir, run, sleep: async () => {} });
    const again = flakyInstaller(0);
    expect(await ensureBrowser('chromium', { lockRoot: t.dir, run: again.run })).toBe('present');
    expect(again.calls).toHaveLength(0);
  });
});
