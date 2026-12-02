// replay_run: runs exported replays without an LLM (Playwright test for web, Maestro for Android),
// imports the results into the run, retries failed targets once and records flakiness.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Context } from '../context.js';
import { ensureBrowser, isManagedBrowser, PINNED_REPLAY_WEB } from '../driver/browsers.js';
import { androidSdkRoot } from '../driver/android.js';
import type { DriverInstaller } from '../driver/install.js';
import { resolveWebBrowser } from '../driver/profiles.js';
import { basePlatform } from '../spec/platform.js';
import { ToolError } from '../tools/result.js';
import { runDirFor } from '../tools/run.js';
import { replayDir, replayKind } from './export.js';
import { importMaestro, importPlaywrightJson, type ImportedTarget } from './import.js';

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type Exec = (command: string, args: string[], options: { cwd: string; env: Record<string, string>; timeoutMs: number; shell?: boolean }) => Promise<ExecResult>;

export const defaultExec: Exec = (command, args, options) =>
  new Promise((resolve) => {
    const child = options.shell
      ? spawn([command, ...args.map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))].join(' '), { cwd: options.cwd, env: options.env, shell: true, windowsHide: true })
      : spawn(command, args, { cwd: options.cwd, env: options.env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d: Buffer) => (stdout = (stdout + d.toString()).slice(-20_000)));
    child.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-20_000)));
    const timer = setTimeout(() => child.kill(), options.timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: `${stderr}\n${String(err)}` });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });

export interface ReplayDeps {
  installer?: DriverInstaller | undefined;
  exec?: Exec;
  log?: (message: string) => void;
  /** Where the Maestro CLI lives; default ~/.maestro/bin. */
  maestroBin?: string;
  lockRoot?: string;
  /** For tests: Chrome's path, or null for "not installed". Default: looked up like Playwright does. */
  chromePath?: string | null;
  /** For tests: replaces the browser download. */
  ensureBrowserFn?: typeof ensureBrowser;
}

export interface ReplayInput {
  runId: string;
  platform: string;
  specIds?: string[] | undefined;
  baseUrl?: string | undefined;
  /** Android device serial; for android replays (the lease mutex is respected). */
  deviceId?: string | undefined;
  retryFailed?: boolean;
}

export interface ReplayTargetResult extends ImportedTarget {
  attempts: number;
  flaky: boolean;
}

const baseEnv = () => Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string'));

export function maestroCommand(binDir = path.join(os.homedir(), '.maestro', 'bin'), platform: NodeJS.Platform = process.platform): { command: string; shell: boolean } {
  const exe = path.join(binDir, platform === 'win32' ? 'maestro.bat' : 'maestro');
  return { command: exe, shell: platform === 'win32' };
}

async function webAttempt(ctx: Context, deps: ReplayDeps, input: ReplayInput, specIds: string[], attempt: number): Promise<ImportedTarget[]> {
  const dir = replayDir(ctx, 'web');
  for (const id of specIds) {
    if (!existsSync(path.join(dir, `${id}.spec.ts`))) throw new ToolError(`no web replay for spec "${id}"; run replay_export first`);
  }
  if (!deps.installer) throw new ToolError('replays need the plugin data folder to install @playwright/test');
  const runner = await deps.installer.ensure(PINNED_REPLAY_WEB);
  const resolved = deps.chromePath === undefined ? resolveWebBrowser(input.platform) : resolveWebBrowser(input.platform, deps.chromePath);
  if (resolved.fellBack) deps.log?.(`${input.platform} prefers Google Chrome, which is not installed; replaying on Playwright ${resolved.browser}`);
  if (isManagedBrowser(resolved.browser)) await (deps.ensureBrowserFn ?? ensureBrowser)(resolved.browser, { lockRoot: deps.lockRoot ?? path.join(os.tmpdir(), 'paritest-locks'), ...(deps.log ? { log: deps.log } : {}) });

  const out = path.join(runDirFor(ctx, input.runId), 'replay-results', `${input.platform.replace(/[:]/g, '_')}-${attempt}`);
  mkdirSync(out, { recursive: true });
  const report = path.join(out, 'results.json');
  const env: Record<string, string> = {
    ...baseEnv(),
    // The generated specs import @playwright/test; resolve it from the pinned installation.
    NODE_PATH: path.join(runner.packageDir, '..', '..'),
    PARITEST_REPORT: report,
    PARITEST_OUTPUT_DIR: path.join(out, 'output'),
    PARITEST_RUN_ID: input.runId,
    ...(resolved.fellBack ? { PARITEST_NO_CHROME: '1' } : {}),
    ...(input.baseUrl ? { PARITEST_BASE_URL: input.baseUrl } : {}),
  };
  const exec = deps.exec ?? defaultExec;
  const res = await exec(process.execPath, [runner.binPath, 'test', '--config', 'playwright.config.ts', `--project=${input.platform}`, ...specIds.map((id) => `${id}.spec.ts`)], {
    cwd: dir,
    env,
    timeoutMs: 15 * 60_000,
  });
  if (!existsSync(report)) {
    throw new ToolError(`Playwright did not write a report (exit ${res.code}): ${(res.stderr || res.stdout).trim().split('\n').slice(-5).join(' | ')}`);
  }
  return importPlaywrightJson(ctx, input.runId, report, { onlyPlatform: input.platform }).filter((t) => specIds.includes(t.specId));
}

async function androidAttempt(ctx: Context, deps: ReplayDeps, input: ReplayInput, specIds: string[], attempt: number): Promise<ImportedTarget[]> {
  if (!input.deviceId) throw new ToolError('android replays need a deviceId');
  const dir = replayDir(ctx, 'android');
  const exec = deps.exec ?? defaultExec;
  const { command, shell } = maestroCommand(deps.maestroBin);
  const sdk = androidSdkRoot();
  const results: ImportedTarget[] = [];
  for (const specId of specIds) {
    const flow = path.join(dir, `${specId}.yaml`);
    if (!existsSync(flow)) throw new ToolError(`no android replay for spec "${specId}"; run replay_export first`);
    const out = path.join(runDirFor(ctx, input.runId), 'replay-results', `android-${specId}-${attempt}`);
    mkdirSync(out, { recursive: true });
    const junit = path.join(out, 'junit.xml');
    const res = await exec(command, ['--device', input.deviceId, 'test', flow, '--format', 'junit', '--output', junit, '--test-output-dir', out, '-e', `RUN_ID=${input.runId}`], {
      cwd: out,
      env: { ...baseEnv(), ...(sdk ? { ANDROID_HOME: sdk } : {}) },
      timeoutMs: 15 * 60_000,
      shell,
    });
    if (res.code === null) throw new ToolError(`could not start Maestro (${command}): ${res.stderr.trim().split('\n').pop()}`);
    results.push(importMaestro(ctx, { runId: input.runId, specId, platform: input.platform, junitPath: junit, artifactsDir: out }));
  }
  return results;
}

/** Runs the replays of a run's targets on one platform; failed targets get one more attempt. */
export async function runReplay(ctx: Context, input: ReplayInput, deps: ReplayDeps = {}): Promise<ReplayTargetResult[]> {
  const repos = ctx.repos();
  const run = repos.runs.get(input.runId);
  if (!run) throw new ToolError(`unknown run id "${input.runId}"`);
  if (run.status === 'finished') throw new ToolError(`run "${input.runId}" is finished`);
  const kind = replayKind(input.platform);
  const targets = repos.runs.targets(input.runId).filter((t) => t.platform === input.platform && (!input.specIds || input.specIds.includes(t.specId)));
  if (targets.length === 0) throw new ToolError(`run "${input.runId}" has no targets on ${input.platform}`);

  let leaseId: string | undefined;
  if (basePlatform(input.platform) === 'android') {
    if (!input.deviceId) throw new ToolError('android replays need a deviceId');
    // Hold the device mutex for the whole replay, like an agentic lease would.
    leaseId = `ls_${ctx.randomHex(4)}`;
    const now = ctx.now();
    repos.leases.releaseExpired(now.toISOString());
    try {
      repos.leases.insert({ leaseId, runId: input.runId, platform: input.platform, deviceId: input.deviceId, acquiredAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3600_000).toISOString() });
    } catch {
      throw new ToolError(`device "${input.deviceId}" is already leased`);
    }
  }

  try {
    if (kind === 'ios') throw new ToolError('iOS replays run on CI (macOS); bring their results in with run_import');
    const attemptFn = kind === 'web' ? webAttempt : androidAttempt;
    const first = await attemptFn(ctx, deps, input, targets.map((t) => t.specId), 1);
    const results = new Map<string, ReplayTargetResult>(first.map((r) => [r.specId, { ...r, attempts: 1, flaky: false }]));
    const failed = first.filter((r) => r.outcome === 'failed').map((r) => r.specId);
    if (failed.length && input.retryFailed !== false) {
      deps.log?.(`replay: retrying ${failed.length} failed target(s) on ${input.platform}`);
      for (const r of await attemptFn(ctx, deps, input, failed, 2)) {
        const firstTry = results.get(r.specId)!;
        // Failed, then passed with nothing changed: flaky, not broken.
        results.set(r.specId, { ...r, attempts: 2, flaky: r.outcome === 'passed', failedStep: r.outcome === 'passed' ? firstTry.failedStep : r.failedStep, error: r.outcome === 'passed' ? firstTry.error : r.error });
      }
    }
    const now = ctx.now().toISOString();
    for (const r of results.values()) {
      repos.flakes.insert({ specId: r.specId, platform: input.platform, stepId: r.failedStep, runId: input.runId, outcome: r.flaky ? 'flaky' : r.outcome === 'passed' ? 'pass' : 'fail', recordedAt: now });
    }
    return [...results.values()];
  } finally {
    if (leaseId) repos.leases.release(leaseId, ctx.now().toISOString());
  }
}

// ---------- flake score ----------

export function flakeScore(ctx: Context, specId: string, platform?: string, stepId?: string) {
  const history = ctx.repos().flakes.history(specId, platform, 50).filter((h) => !stepId || h.stepId === stepId || h.outcome === 'pass');
  const count = (o: string) => history.filter((h) => h.outcome === o).length;
  const runs = history.length;
  const flaky = count('flaky');
  const fail = count('fail');
  return {
    specId,
    platform: platform ?? null,
    stepId: stepId ?? null,
    runs,
    pass: count('pass'),
    fail,
    flaky,
    /** Share of runs where the target failed once and then passed unchanged. */
    flakyRate: runs ? Math.round((flaky / runs) * 100) / 100 : 0,
    failRate: runs ? Math.round((fail / runs) * 100) / 100 : 0,
    flakySteps: [...new Set(history.filter((h) => h.outcome === 'flaky' && h.stepId).map((h) => h.stepId))],
    recent: history.slice(0, 10).map((h) => ({ runId: h.runId, outcome: h.outcome, stepId: h.stepId, at: h.recordedAt })),
  };
}
