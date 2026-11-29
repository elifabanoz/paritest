// run_import: brings replay results (Playwright JSON, Maestro) into a run as steps, evidence and
// observations, so replays land in the same reports and parity diffs as agentic runs.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Context } from '../context.js';
import type { StepStatus } from '../db/repositories.js';
import type { Spec } from '../spec/types.js';
import { attachEvidence, recordObservation, recordStep } from '../tools/record.js';
import { ToolError } from '../tools/result.js';
import { requireTarget } from '../tools/target.js';

export const NULL_SENTINEL = '\u0000null';

interface PwAttachment { name: string; contentType?: string; path?: string; body?: string }
interface PwStep { title: string; duration?: number; error?: { message?: string } }
interface PwAnnotation { type: string; description?: string }
interface PwResult { status: string; duration?: number; error?: { message?: string }; errors?: { message?: string }[]; steps?: PwStep[]; attachments?: PwAttachment[]; annotations?: PwAnnotation[] }
interface PwTest { projectName: string; results: PwResult[]; annotations?: PwAnnotation[] }
interface PwSpec { title: string; tests: PwTest[] }
interface PwSuite { title?: string; specs?: PwSpec[]; suites?: PwSuite[] }
interface PwReport { suites?: PwSuite[] }

export interface ImportedTarget {
  specId: string;
  platform: string;
  /** passed = every step done; failed = a step failed or the test did not finish. */
  outcome: 'passed' | 'failed';
  steps: { stepId: string; status: StepStatus }[];
  failedStep: string | null;
  error: string | null;
}

/** Assertion and wait failures mean the expected UI did not appear: blocked. Anything else: error. */
export function stepStatusFromError(message: string | undefined): StepStatus {
  if (!message) return 'done';
  return /expect\(|toBeVisible|toBeHidden|toHaveText|toContainText|toHaveURL|Timed out|timeout/i.test(message) ? 'blocked' : 'error';
}

const strip = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '').trim();
const short = (s: string | undefined) => (s ? strip(s).split('\n').slice(0, 3).join(' ').slice(0, 600) : undefined);

function* walk(suites: readonly PwSuite[] | undefined): Generator<PwSpec> {
  for (const s of suites ?? []) {
    for (const sp of s.specs ?? []) yield sp;
    yield* walk(s.suites);
  }
}

function observeStepOf(spec: Spec): Map<string, string> {
  const m = new Map<string, string>();
  for (const s of spec.steps) for (const k of Object.keys(s.observe ?? {})) m.set(k, s.id);
  return m;
}

/** Imports the last result of every test in a Playwright JSON report whose title starts with "<specId>:". */
export function importPlaywrightJson(ctx: Context, runId: string, reportPath: string, opts: { onlyPlatform?: string | undefined } = {}): ImportedTarget[] {
  let report: PwReport;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8')) as PwReport;
  } catch (err) {
    throw new ToolError(`cannot read Playwright JSON report ${reportPath}: ${(err as Error).message}`);
  }
  const reportDir = path.dirname(reportPath);
  const imported: ImportedTarget[] = [];

  for (const sp of walk(report.suites)) {
    const specId = sp.title.split(':')[0]!.trim();
    for (const t of sp.tests) {
      if (opts.onlyPlatform && t.projectName !== opts.onlyPlatform) continue;
      const result = t.results.at(-1);
      if (!result) continue;
      const key = { runId, specId, platform: t.projectName };
      const { spec } = requireTarget(ctx, key);
      const annotations = [...(t.annotations ?? []), ...(result.annotations ?? [])];
      const stepFailures = new Map(
        annotations.filter((a) => a.type.startsWith('paritest:step-failed:')).map((a) => [a.type.slice('paritest:step-failed:'.length), a.description ?? 'failed'] as const),
      );
      const pwSteps = new Map((result.steps ?? []).map((s) => [s.title, s] as const));
      const testError = short(result.error?.message ?? result.errors?.[0]?.message);

      const steps: ImportedTarget['steps'] = [];
      let failedStep: string | null = null;
      for (const step of spec.steps) {
        const pw = pwSteps.get(step.id);
        if (!pw) break; // the test stopped before this step
        const evidenceIds: string[] = [];
        const shot = result.attachments?.find((a) => a.name === `paritest:after:${step.id}`);
        if (shot) {
          const p = shot.path ? path.resolve(reportDir, shot.path) : undefined;
          const ev =
            p && existsSync(p)
              ? attachEvidence(ctx, { ...key, stepId: step.id, kind: 'screenshot', path: p, meta: { phase: 'after', source: 'replay' } })
              : shot.body
                ? attachEvidence(ctx, { ...key, stepId: step.id, kind: 'screenshot', bytes: Buffer.from(shot.body, 'base64'), extension: 'png', meta: { phase: 'after', source: 'replay' } })
                : undefined;
          if (ev) evidenceIds.push(ev.id);
        }
        const failure = short(pw.error?.message) ?? (stepFailures.has(step.id) ? short(stepFailures.get(step.id)) : undefined);
        let status: StepStatus = failure ? stepStatusFromError(failure) : 'done';
        // A step without its screenshot did not finish, even if Playwright did not attach an error to it.
        if (status === 'done' && evidenceIds.length === 0) status = 'error';
        recordStep(ctx, {
          ...key,
          stepId: step.id,
          status,
          action: 'replay',
          evidenceIds,
          durationMs: pw.duration,
          note: failure ?? (status === 'error' ? (testError ?? 'step did not complete') : undefined),
        });
        steps.push({ stepId: step.id, status });
        if (status !== 'done' && !failedStep) failedStep = step.id;
        if (status !== 'done' && (step.on_fail ?? 'stop') === 'stop') break;
      }

      const stepOf = observeStepOf(spec);
      for (const a of annotations.filter((x) => x.type.startsWith('paritest:observe:'))) {
        const k = a.type.slice('paritest:observe:'.length);
        const stepId = stepOf.get(k);
        if (!stepId || !steps.some((s) => s.stepId === stepId)) continue;
        recordObservation(ctx, { ...key, stepId, key: k, rawValue: a.description === NULL_SENTINEL ? null : (a.description ?? null) });
      }

      const passed = result.status === 'passed' && steps.length === spec.steps.length && steps.every((s) => s.status === 'done');
      imported.push({
        specId,
        platform: t.projectName,
        outcome: passed ? 'passed' : 'failed',
        steps,
        failedStep: passed ? null : (failedStep ?? spec.steps[steps.length]?.id ?? null),
        error: passed ? null : (testError ?? null),
      });
    }
  }
  if (imported.length === 0) throw new ToolError(`no paritest tests found in ${reportPath}${opts.onlyPlatform ? ` for project ${opts.onlyPlatform}` : ''}`);
  return imported;
}

/**
 * Imports a Maestro replay of one spec: steps with a `paritest-after-<step>` screenshot in
 * `artifactsDir` are done; the first step without one failed with the JUnit failure message.
 */
export function importMaestro(ctx: Context, input: { runId: string; specId: string; platform: string; junitPath?: string | undefined; artifactsDir: string }): ImportedTarget {
  const key = { runId: input.runId, specId: input.specId, platform: input.platform };
  const { spec } = requireTarget(ctx, key);
  if (!existsSync(input.artifactsDir)) throw new ToolError(`Maestro output folder not found: ${input.artifactsDir}`);
  const shots = new Map<string, string>();
  const scan = (dir: string, depth = 0) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) scan(p, depth + 1);
      const m = e.isFile() ? e.name.match(/^paritest-after-([a-z0-9-]+)\.png$/) : null;
      if (m) shots.set(m[1]!, p);
    }
  };
  scan(input.artifactsDir);

  let failure: string | undefined;
  if (input.junitPath && existsSync(input.junitPath)) {
    const xml = readFileSync(input.junitPath, 'utf8');
    const m = xml.match(/<(failure|error)\b[^>]*>([\s\S]*?)<\/\1>/) ?? xml.match(/<(failure|error)\b[^>]*\/>/);
    if (m) {
      const attr = m[0].match(/message="([^"]*)"/)?.[1];
      const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
      failure = short(decode(attr || m[2] || 'failed'));
    }
  }

  const steps: ImportedTarget['steps'] = [];
  let failedStep: string | null = null;
  for (const step of spec.steps) {
    const base = input.platform.split(':')[0] as 'android' | 'ios';
    if (step.platform_overrides?.[base]?.skip) {
      recordStep(ctx, { ...key, stepId: step.id, status: 'skipped', action: 'replay', evidenceIds: [] });
      steps.push({ stepId: step.id, status: 'skipped' });
      continue;
    }
    const shot = shots.get(step.id);
    if (shot) {
      const ev = attachEvidence(ctx, { ...key, stepId: step.id, kind: 'screenshot', path: shot, meta: { phase: 'after', source: 'replay' } });
      recordStep(ctx, { ...key, stepId: step.id, status: 'done', action: 'replay', evidenceIds: [ev.id] });
      steps.push({ stepId: step.id, status: 'done' });
      continue;
    }
    // Maestro reports missing or invisible elements and failed waits as assertion failures: blocked.
    const status: StepStatus = failure && (/not (visible|found)|Assertion|timed out|timeout/i.test(failure) || stepStatusFromError(failure) === 'blocked') ? 'blocked' : 'error';
    recordStep(ctx, { ...key, stepId: step.id, status, action: 'replay', evidenceIds: [], note: failure ?? 'the replay stopped before this step' });
    steps.push({ stepId: step.id, status });
    failedStep = step.id;
    if ((step.on_fail ?? 'stop') === 'stop') break;
  }
  const passed = failedStep === null && steps.length === spec.steps.length;
  return { specId: input.specId, platform: input.platform, outcome: passed ? 'passed' : 'failed', steps, failedStep, error: passed ? null : (failure ?? null) };
}
