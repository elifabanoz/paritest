import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Context } from '../src/context.js';
import type { DriverInstaller } from '../src/driver/install.js';
import { exportReplay, tracedBaseUrl, tracedTargets } from '../src/replay/export.js';
import { importMaestro, importPlaywrightJson, stepStatusFromError } from '../src/replay/import.js';
import { flakeScore, maestroCommand, runReplay, type Exec } from '../src/replay/run.js';
import { saveSpec } from '../src/spec/store.js';
import { createRun } from '../src/tools/run.js';
import { fixture, testContext } from './helpers.js';
import { PNG_1PX } from './fake-driver.js';

const SPEC = 'paywall-monthly-purchase';
const STEPS = ['open-paywall', 'read-plans', 'purchase'];
let ctx: Context;
let dir: string;
let cleanup: () => void;
let runId: string;

beforeEach(() => {
  ({ ctx, dir, cleanup } = testContext());
  saveSpec(ctx, fixture('paywall-monthly.yaml'));
  runId = createRun(ctx, { specIds: [SPEC], platforms: ['web:iphone-webkit', 'android'], mode: 'replay' }).runId;
});
afterEach(() => cleanup());

/** A Playwright JSON report like the real reporter writes, for the given number of finished steps. */
function pwReport(file: string, platform: string, doneSteps: number, failure?: string) {
  const out = path.dirname(file);
  mkdirSync(out, { recursive: true });
  const attachments = STEPS.slice(0, doneSteps).map((s) => {
    const p = path.join(out, `${s}.png`);
    writeFileSync(p, Buffer.from(PNG_1PX, 'base64'));
    return { name: `paritest:after:${s}`, contentType: 'image/png', path: p };
  });
  const steps = STEPS.slice(0, doneSteps + (failure ? 1 : 0)).map((s, i) => ({ title: s, duration: 10, ...(failure && i === doneSteps ? { error: { message: failure } } : {}) }));
  const annotations = doneSteps >= 2 ? [
    { type: 'paritest:observe:monthly_price', description: '$4.99 / month' },
    { type: 'paritest:observe:trial_text', description: '7-day free trial' },
    { type: 'paritest:observe:restore_button', description: '\u0000null' },
  ] : [];
  const report = { suites: [{ title: `${SPEC}.spec.ts`, specs: [{ title: `${SPEC}: Monthly subscription purchase`, tests: [{ projectName: platform, annotations, results: [{ status: failure || doneSteps < 3 ? 'failed' : 'passed', steps, attachments, ...(failure ? { error: { message: failure } } : {}) }] }] }] }] };
  writeFileSync(file, JSON.stringify(report));
}

describe('replay_export', () => {
  it('writes the replay to the run folder and to .paritest/replay, with a config for web', () => {
    writeFileSync(path.join(ctx.dataDir, 'runs', runId, 'trace.jsonl'), `${JSON.stringify({ event: 'call', tool: 'browser_navigate', specId: SPEC, stepId: 'open-paywall', args: { url: 'http://localhost:8099/home' } })}\n`);
    const web = exportReplay(ctx, { runId, specId: SPEC, platform: 'web:iphone-webkit' });
    expect(web.replay).toBe(path.join(ctx.dataDir, 'replay', 'web', `${SPEC}.spec.ts`));
    expect(readFileSync(web.replay, 'utf8')).toContain('process.env.PARITEST_BASE_URL ?? "http://localhost:8099"');
    const config = readFileSync(path.join(ctx.dataDir, 'replay', 'web', 'playwright.config.ts'), 'utf8');
    expect(config).toContain(`{ name: "web:iphone-webkit", use: { ...devices["iPhone 15"] } }`);
    // Pixel replays on installed Chrome, or on full Chromium (no headless shell) when replay_run finds no Chrome.
    expect(config).toContain(`{ name: "web:pixel-chrome", use: { ...devices["Pixel 7"], channel: process.env.PARITEST_NO_CHROME ? 'chromium' : 'chrome' } }`);
    expect(existsSync(path.join(ctx.dataDir, 'runs', runId, 'replay', 'web', `${SPEC}.spec.ts`))).toBe(true);
    const android = exportReplay(ctx, { runId, specId: SPEC, platform: 'android', appId: 'com.paritest.demo' });
    expect(readFileSync(android.replay, 'utf8')).toContain('appId: com.paritest.demo');
    expect(() => exportReplay(ctx, { runId, specId: SPEC, platform: 'android' })).toThrow(/appId/);
  });

  it('takes the base URL and working locators from the trace', () => {
    const trace = [
      { event: 'call', tool: 'browser_navigate', specId: SPEC, args: { url: 'http://localhost:8081/x?y=1' } },
      { event: 'call', tool: 'browser_click', specId: SPEC, stepId: 'purchase', isError: true, args: { target: 'e9' } },
      { event: 'call', tool: 'browser_click', specId: SPEC, stepId: 'purchase', args: { target: "getByText('Monthly')" } },
    ];
    expect(tracedBaseUrl(trace, SPEC)).toBe('http://localhost:8081');
    expect(tracedTargets(trace, SPEC)).toEqual({ purchase: "getByText('Monthly')" });
  });
});

describe('run_import (Playwright JSON)', () => {
  it('records steps, screenshots and observations; a failed expectation blocks the step', () => {
    const file = path.join(dir, 'pw', 'results.json');
    pwReport(file, 'web:iphone-webkit', 2, 'expect(locator).toBeVisible() failed: Timed out 20000ms waiting for getByTestId("premium-badge")');
    const [t] = importPlaywrightJson(ctx, runId, file);
    expect(t).toMatchObject({ platform: 'web:iphone-webkit', outcome: 'failed', failedStep: 'purchase' });
    expect(t!.steps.map((s) => s.status)).toEqual(['done', 'done', 'blocked']);
    const key = { runId, specId: SPEC, platform: 'web:iphone-webkit' };
    expect(ctx.repos().evidence.forTarget(key).map((e) => [e.stepId, e.kind, e.meta.source])).toEqual([['open-paywall', 'screenshot', 'replay'], ['read-plans', 'screenshot', 'replay']]);
    const obs = Object.fromEntries(ctx.repos().observations.forTarget(key).map((o) => [o.key, o.normalizedValue]));
    expect(obs).toEqual({ monthly_price: 'USD 4.99 /month', trial_text: '7-day free trial', restore_button: 'absent' });
    expect(ctx.repos().runs.target(key)!.status).toBe('blocked');
  });

  it('classifies errors', () => {
    expect(stepStatusFromError('expect(locator).toHaveText(expected) failed')).toBe('blocked');
    expect(stepStatusFromError('TypeError: page.foo is not a function')).toBe('error');
  });
});

describe('replay_run', () => {
  const fakeInstaller = (root: string) => ({ ensure: async () => ({ name: '@playwright/test', version: 'x', spec: 'x', packageDir: path.join(root, 'node_modules', '@playwright', 'test'), binPath: path.join(root, 'cli.js') }) }) as unknown as DriverInstaller;

  function setupWebReplay() {
    mkdirSync(path.join(ctx.dataDir, 'replay', 'web'), { recursive: true });
    writeFileSync(path.join(ctx.dataDir, 'replay', 'web', `${SPEC}.spec.ts`), '// replay');
  }

  it('retries a failed target once and marks fail-then-pass as flaky', async () => {
    setupWebReplay();
    let attempt = 0;
    const exec: Exec = async (_cmd, args, options) => {
      attempt++;
      expect(args).toContain('--project=web:iphone-webkit');
      expect(options.env.NODE_PATH).toBe(path.join(dir, 'drv', 'node_modules'));
      // first attempt: the purchase step times out; second attempt: everything passes
      pwReport(options.env.PARITEST_REPORT!, 'web:iphone-webkit', attempt === 1 ? 2 : 3, attempt === 1 ? 'Timed out 20000ms waiting for expect(locator).toBeVisible()' : undefined);
      return { code: attempt === 1 ? 1 : 0, stdout: '', stderr: '' };
    };
    const [r] = await runReplay(ctx, { runId, platform: 'web:iphone-webkit' }, { installer: fakeInstaller(path.join(dir, 'drv')), exec, lockRoot: dir });
    expect(attempt).toBe(2);
    expect(r).toMatchObject({ outcome: 'passed', attempts: 2, flaky: true, failedStep: 'purchase' });
    expect(ctx.repos().runs.target({ runId, specId: SPEC, platform: 'web:iphone-webkit' })!.status).toBe('completed');
    const score = flakeScore(ctx, SPEC, 'web:iphone-webkit');
    expect(score).toMatchObject({ runs: 1, flaky: 1, flakyRate: 1, flakySteps: ['purchase'] });
  });

  it('replays the Pixel profile on Chrome, or on downloaded Chromium when Chrome is missing', async () => {
    setupWebReplay();
    const pixelRun = createRun(ctx, { specIds: [SPEC], platforms: ['web:pixel-chrome'], mode: 'replay' }).runId;
    for (const chromePath of ['C:\\Chrome\\chrome.exe', null]) {
      const downloads: string[] = [];
      let env: Record<string, string> = {};
      const exec: Exec = async (_c, _a, options) => {
        env = options.env;
        pwReport(options.env.PARITEST_REPORT!, 'web:pixel-chrome', 3);
        return { code: 0, stdout: '', stderr: '' };
      };
      await runReplay(ctx, { runId: pixelRun, platform: 'web:pixel-chrome' }, {
        installer: fakeInstaller(path.join(dir, 'drv')), exec, lockRoot: dir, chromePath,
        ensureBrowserFn: (async (b: string) => { downloads.push(b); return 'present'; }) as never,
      });
      expect(downloads).toEqual(chromePath ? [] : ['chromium']);
      expect(env.PARITEST_NO_CHROME).toBe(chromePath ? undefined : '1');
    }
  });

  it('reports a consistent failure as a failure, and needs an export first', async () => {
    const exec: Exec = async (_c, _a, options) => {
      pwReport(options.env.PARITEST_REPORT!, 'web:iphone-webkit', 1, 'expect(locator).toBeVisible() failed');
      return { code: 1, stdout: '', stderr: '' };
    };
    await expect(runReplay(ctx, { runId, platform: 'web:iphone-webkit' }, { installer: fakeInstaller(dir), exec })).rejects.toThrow(/run replay_export first/);
    setupWebReplay();
    const [r] = await runReplay(ctx, { runId, platform: 'web:iphone-webkit' }, { installer: fakeInstaller(dir), exec, lockRoot: dir });
    expect(r).toMatchObject({ outcome: 'failed', attempts: 2, flaky: false, failedStep: 'read-plans' });
    expect(flakeScore(ctx, SPEC).fail).toBe(1);
  });

  it('holds the Android device for the replay and imports Maestro screenshots', async () => {
    mkdirSync(path.join(ctx.dataDir, 'replay', 'android'), { recursive: true });
    writeFileSync(path.join(ctx.dataDir, 'replay', 'android', `${SPEC}.yaml`), 'appId: x\n---\n- launchApp\n');
    const exec: Exec = async (cmd, args, options) => {
      expect(args.slice(0, 3)).toEqual(['--device', 'emulator-5554', 'test']);
      expect(ctx.repos().leases.activeForDevice('emulator-5554')).toBeTruthy(); // mutex held while Maestro runs
      for (const s of STEPS) writeFileSync(path.join(options.cwd, `paritest-after-${s}.png`), Buffer.from(PNG_1PX, 'base64'));
      return { code: 0, stdout: '', stderr: '' };
    };
    const [r] = await runReplay(ctx, { runId, platform: 'android', deviceId: 'emulator-5554' }, { exec, maestroBin: dir });
    expect(r).toMatchObject({ outcome: 'passed', attempts: 1, flaky: false });
    expect(ctx.repos().leases.activeForDevice('emulator-5554')).toBeUndefined();
    expect(maestroCommand('/m', 'win32')).toEqual({ command: path.join('/m', 'maestro.bat'), shell: true });
  });
});

describe('run_import (Maestro)', () => {
  it('marks steps done by their screenshots and the first missing one with the JUnit failure', () => {
    const out = path.join(dir, 'maestro');
    mkdirSync(path.join(out, 'nested'), { recursive: true });
    writeFileSync(path.join(out, 'nested', 'paritest-after-open-paywall.png'), Buffer.from(PNG_1PX, 'base64'));
    writeFileSync(path.join(out, 'junit.xml'), '<testsuites><testsuite><testcase name="x"><failure message="Element not found: Id matching regex: plan-monthly">trace</failure></testcase></testsuite></testsuites>');
    const r = importMaestro(ctx, { runId, specId: SPEC, platform: 'android', junitPath: path.join(out, 'junit.xml'), artifactsDir: out });
    expect(r).toMatchObject({ outcome: 'failed', failedStep: 'read-plans', error: 'Element not found: Id matching regex: plan-monthly' });
    expect(r.steps).toEqual([{ stepId: 'open-paywall', status: 'done' }, { stepId: 'read-plans', status: 'blocked' }]);
  });
});
