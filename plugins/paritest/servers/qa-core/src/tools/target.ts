import type { Context } from '../context.js';
import type { RunRecord, TargetKey, TargetRecord, TargetStatus } from '../db/repositories.js';
import { loadSpec } from '../spec/store.js';
import type { Spec, Step } from '../spec/types.js';
import { ToolError } from './result.js';

export interface TargetContext {
  run: RunRecord;
  target: TargetRecord;
  spec: Spec;
}

/** Loads run, target and spec for a recording call, rejecting unknown or finished runs. */
export function requireTarget(ctx: Context, key: TargetKey, { writable = true } = {}): TargetContext {
  const { runs } = ctx.repos();
  const run = runs.get(key.runId);
  if (!run) throw new ToolError(`unknown run id "${key.runId}"`);
  if (writable && run.status === 'finished') throw new ToolError(`run "${key.runId}" is finished; it can no longer be changed`);
  const target = runs.target(key);
  if (!target) {
    throw new ToolError(`run "${key.runId}" has no target ${key.specId}@${key.platform}`, {
      targets: runs.targets(key.runId).map((t) => `${t.specId}@${t.platform}`),
    });
  }
  return { run, target, spec: loadSpec(ctx, key.specId).spec };
}

export function requireStep(spec: Spec, stepId: string): Step {
  const step = spec.steps.find((s) => s.id === stepId);
  if (!step) throw new ToolError(`spec "${spec.id}" has no step "${stepId}"`, { steps: spec.steps.map((s) => s.id) });
  return step;
}

/**
 * Derives a target's status from its latest attempt per step:
 * blocked/error on a step with on_fail=stop ends the target; all steps done or skipped completes it.
 */
export function deriveTargetStatus(spec: Spec, latest: ReadonlyMap<string, string>): TargetStatus {
  for (const step of spec.steps) {
    const s = latest.get(step.id);
    if ((s === 'blocked' || s === 'error') && (step.on_fail ?? 'stop') === 'stop') return s;
  }
  const finished = spec.steps.every((step) => {
    const s = latest.get(step.id);
    return s === 'done' || s === 'skipped' || ((s === 'blocked' || s === 'error') && step.on_fail === 'continue');
  });
  return finished ? 'completed' : 'running';
}
