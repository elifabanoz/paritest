// M4 acceptance: an exported replay runs without an LLM on real browsers, its results feed the same
// parity diff as an agentic run, and the demo's deliberately flaky step is classified as flaky.
// Opt in with PARITEST_E2E=1 (installs the pinned @playwright/test on first run).
import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DriverInstaller } from '../src/driver/install.js';
import { exportReplay } from '../src/replay/export.js';
import { flakeScore, runReplay } from '../src/replay/run.js';
import { readSpecFile, saveSpec } from '../src/spec/store.js';
import { runParity } from '../src/tools/judge.js';
import { createRun } from '../src/tools/run.js';
import { testContext } from './helpers.js';

const PLUGIN = path.join(import.meta.dirname, '..', '..', '..');
const PROFILES = ['web:desktop-chrome', 'web:iphone-webkit', 'web:pixel-chrome'];
const PORT = 8131;
const BASE = `http://localhost:${PORT}`;

describe.runIf(process.env.PARITEST_E2E === '1')('LLM-free replay end to end', () => {
  let server: ChildProcess;
  const dataDir = path.join(os.tmpdir(), 'paritest-e2e-plugin-data');
  const deps = () => ({ installer: new DriverInstaller({ dataDir }), lockRoot: path.join(dataDir, 'locks') });

  beforeAll(async () => {
    server = spawn(process.execPath, [path.join(PLUGIN, 'scripts', 'serve-demo.mjs'), '--port', String(PORT), '--ttl', '10'], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise<void>((resolve, reject) => {
      server.stdout!.on('data', (d: Buffer) => d.toString().includes('ready') && resolve());
      server.on('exit', (c) => reject(new Error(`demo server exited ${c}`)));
    });
  });
  afterAll(() => {
    server.kill();
  });

  function setup(specFiles: string[], platforms: string[]) {
    const t = testContext();
    const c = { ...t.ctx, pluginRoot: PLUGIN };
    const ids = specFiles.map((f) => saveSpec(t.ctx, readSpecFile(c, path.join(PLUGIN, 'demo', 'specs', f))).specId);
    const { runId } = createRun(t.ctx, { specIds: ids, platforms, mode: 'replay' });
    for (const id of ids) exportReplay(t.ctx, { runId, specId: id, platform: platforms[0]!, baseUrl: BASE });
    return { ...t, ids, runId };
  }

  it('replays the demo on three profiles and finds the same parity differences', async () => {
    const { ctx, cleanup, runId } = setup(['login.yaml', 'paywall.yaml'], PROFILES);
    try {
      for (const platform of PROFILES) {
        const results = await runReplay(ctx, { runId, platform, retryFailed: false }, deps());
        expect(results.map((r) => [r.specId, r.outcome])).toEqual([
          ['login-valid-credentials', 'passed'],
          ['paywall-parity', 'passed'],
        ]);
      }
      const parity = runParity(ctx, runId).find((p) => p.specId === 'paywall-parity')!;
      expect(parity.realDiffs.map((d) => d.key).sort()).toEqual(['restore_button', 'trial_end', 'yearly_price']);
      expect(parity.expectedDiffs.map((d) => d.key).sort()).toEqual(['app_banner', 'plan_hint']);
      const trial = parity.realDiffs.find((d) => d.key === 'trial_end')!;
      expect(trial.valuesByPlatform['web:iphone-webkit']!.raw).toBe('Trial ends Invalid Date');
    } finally {
      cleanup();
    }
  }, 600_000);

  it('classifies the deliberately flaky restore step as flaky', async () => {
    // The demo's store lookup takes 0.3-2.5 s and the spec waits 1.5 s: each attempt passes about
    // 70% of the time, so "failed, then passed on the retry" (~21% of runs) shows up within 20 runs
    // with 99% probability.
    const outcomes: string[] = [];
    let flakyRun: { ctx: ReturnType<typeof testContext>['ctx']; runId: string } | undefined;
    const cleanups: (() => void)[] = [];
    try {
      for (let i = 0; i < 20 && !flakyRun; i++) {
        const { ctx, cleanup, runId } = setup(['restore.yaml'], ['web:desktop-chrome']);
        cleanups.push(cleanup);
        const [r] = await runReplay(ctx, { runId, platform: 'web:desktop-chrome' }, deps());
        outcomes.push(r!.flaky ? 'flaky' : r!.outcome);
        expect(r!.failedStep === null || r!.failedStep === 'restore').toBe(true); // nothing else may fail
        if (r!.flaky) flakyRun = { ctx, runId };
      }
      console.log(`[measure] restore replay outcomes: ${outcomes.join(', ')}`);
      expect(flakyRun).toBeDefined();
      const score = flakeScore(flakyRun!.ctx, 'restore-purchases', 'web:desktop-chrome');
      expect(score).toMatchObject({ flaky: 1, flakySteps: ['restore'] });
    } finally {
      cleanups.forEach((c) => c());
    }
  }, 900_000);
});
