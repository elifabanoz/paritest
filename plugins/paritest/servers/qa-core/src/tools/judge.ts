import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Context } from '../context.js';
import { VERDICTS, type TargetKey, type Verdict, type VerdictRecord } from '../db/repositories.js';
import { computeParity, type PlatformValue } from '../parity/diff.js';
import { loadSpec } from '../spec/store.js';
import { targetShape } from './record.js';
import { guarded, ok, ToolError } from './result.js';
import { runDirFor } from './run.js';
import { SPEC_ID } from './spec.js';
import { requireTarget } from './target.js';

const TEXT_KINDS = new Set(['a11y_tree', 'console', 'network', 'logcat', 'observation']);
export const MAX_INLINE_TEXT = 20_000;
const EVIDENCE_ID = /^ev_[0-9a-f]{12}$/;

// ---------- evidence for the oracle ----------

/**
 * The steps each piece of evidence belongs to. Evidence is captured under the step that was running,
 * but a later step can rely on it too: a read step often uses the screen the previous step left, and
 * cites that tree in its step record (step_record evidenceIds) or in its observations.
 */
export function evidenceSteps(ctx: Context, key: TargetKey): Map<string, Set<string>> {
  const repos = ctx.repos();
  const steps = new Map<string, Set<string>>();
  const link = (evidenceId: string | null, stepId: string) => {
    if (!evidenceId) return;
    const set = steps.get(evidenceId) ?? new Set<string>();
    set.add(stepId);
    steps.set(evidenceId, set);
  };
  for (const e of repos.evidence.forTarget(key)) if (e.stepId) link(e.id, e.stepId);
  for (const s of repos.steps.forTarget(key)) for (const id of s.evidenceIds) link(id, s.stepId);
  for (const o of repos.observations.forTarget(key)) link(o.evidenceId, o.stepId);
  return steps;
}

/**
 * What the oracle may see: the spec's step outcomes, observations and evidence. Runner notes are
 * deliberately left out, so the judge never reads the runner's own account of what happened.
 */
export function listEvidence(ctx: Context, key: TargetKey, opts: { stepIds?: string[] | undefined; includeText?: boolean } = {}) {
  requireTarget(ctx, key, { writable: false });
  const repos = ctx.repos();
  const runDir = runDirFor(ctx, key.runId);
  const latest = new Map<string, string>();
  for (const s of repos.steps.forTarget(key)) latest.set(s.stepId, s.status);
  const wanted = opts.stepIds?.length ? new Set(opts.stepIds) : undefined;
  const linked = evidenceSteps(ctx, key);

  const evidence = repos.evidence
    .forTarget(key)
    .filter((e) => !wanted || [...(linked.get(e.id) ?? [])].some((s) => wanted.has(s)))
    .map((e) => {
      const file = path.join(runDir, e.path);
      const usedBy = [...(linked.get(e.id) ?? [])].filter((s) => s !== e.stepId);
      const item: Record<string, unknown> = { evidenceId: e.id, stepId: e.stepId, kind: e.kind, phase: e.meta.phase ?? null, path: file };
      if (usedBy.length) item.alsoUsedBy = usedBy;
      if (opts.includeText !== false && TEXT_KINDS.has(e.kind)) {
        try {
          const text = readFileSync(file, 'utf8');
          item.text = text.length > MAX_INLINE_TEXT ? `${text.slice(0, MAX_INLINE_TEXT)}\n…[truncated; read ${file} for the rest]` : text;
        } catch {
          item.text = null;
        }
      } else {
        try {
          item.bytes = statSync(file).size;
        } catch {
          item.bytes = null;
        }
      }
      return item;
    });

  return {
    ...key,
    steps: [...latest.entries()].filter(([id]) => !wanted || wanted.has(id)).map(([stepId, status]) => ({ stepId, status })),
    observations: repos.observations
      .forTarget(key)
      .filter((o) => !wanted || wanted.has(o.stepId))
      .map(({ stepId, key: k, rawValue, normalizedValue, evidenceId }) => ({ stepId, key: k, rawValue, normalizedValue, evidenceId })),
    evidence,
  };
}

// ---------- verdicts ----------

export interface VerdictInput extends TargetKey {
  assertionId: string;
  verdict: Verdict;
  confidence: number;
  reasoning: string;
  evidenceIds: string[];
}

export function setVerdict(ctx: Context, input: VerdictInput): VerdictRecord {
  const { spec } = requireTarget(ctx, input);
  const assertion = spec.assertions?.find((a) => a.id === input.assertionId);
  if (!assertion) {
    throw new ToolError(`spec "${spec.id}" has no assertion "${input.assertionId}"`, { assertions: (spec.assertions ?? []).map((a) => a.id) });
  }
  if (input.evidenceIds.length === 0) throw new ToolError('a verdict needs evidence ids; without enough evidence the verdict is inconclusive, and even that cites what was looked at');
  const repos = ctx.repos();
  const linked = evidenceSteps(ctx, input);
  let fromAllowedStep = false;
  for (const id of input.evidenceIds) {
    const e = repos.evidence.get(id);
    if (!e || e.runId !== input.runId || e.specId !== input.specId || e.platform !== input.platform) {
      throw new ToolError(`evidence "${id}" does not belong to ${input.specId}@${input.platform} in run ${input.runId}`);
    }
    if ([...(linked.get(id) ?? [])].some((s) => assertion.evidence_from.includes(s))) fromAllowedStep = true;
  }
  if (!fromAllowedStep) {
    const usable = [...linked.entries()].filter(([, s]) => [...s].some((x) => assertion.evidence_from.includes(x))).map(([id]) => id);
    throw new ToolError(`cite at least one evidence id from the assertion's evidence_from steps (${assertion.evidence_from.join(', ')})`, { usableEvidenceIds: usable });
  }
  const record: VerdictRecord = { ...input, createdAt: ctx.now().toISOString() };
  repos.verdicts.upsert(record);
  return record;
}

// ---------- parity ----------

export function diffId(runId: string, specId: string, key: string): string {
  return `df_${createHash('sha256').update(`${runId}\u0000${specId}\u0000${key}`).digest('hex').slice(0, 12)}`;
}

export function runParity(ctx: Context, runId: string, specId?: string) {
  const repos = ctx.repos();
  const run = repos.runs.get(runId);
  if (!run) throw new ToolError(`unknown run id "${runId}"`);
  if (specId && !run.specIds.includes(specId)) throw new ToolError(`run "${runId}" does not include spec "${specId}"`);
  const targets = repos.runs.targets(runId);

  return (specId ? [specId] : run.specIds).map((sid) => {
    const { spec } = loadSpec(ctx, sid);
    const order = (p: string) => run.platforms.indexOf(p);
    const platforms = targets.filter((t) => t.specId === sid).map((t) => t.platform).sort((a, b) => order(a) - order(b));
    const observations: Record<string, Record<string, PlatformValue>> = {};
    const stepStatus: Record<string, Record<string, string>> = {};
    for (const p of platforms) {
      const key = { runId, specId: sid, platform: p };
      observations[p] = Object.fromEntries(repos.observations.forTarget(key).map((o) => [o.key, { raw: o.rawValue, normalized: o.normalizedValue }]));
      stepStatus[p] = {};
      for (const s of repos.steps.forTarget(key)) stepStatus[p][s.stepId] = s.status;
    }
    const computed = computeParity({ spec, platforms, observations, stepStatus });
    const stored = repos.diffs.replaceForSpec(
      runId,
      sid,
      computed.map((d) => ({
        id: diffId(runId, sid, d.key), runId, specId: sid, key: d.key, stepId: d.stepId, kind: d.kind,
        valuesByPlatform: d.valuesByPlatform, ruleExpected: d.expected, rule: d.rule, reason: d.reason, explanation: d.explanation,
      })),
    );
    const view = (d: (typeof stored)[number]) => ({
      diffId: d.id, key: d.key, stepId: d.stepId, kind: d.kind, explanation: d.explanation,
      valuesByPlatform: d.valuesByPlatform, rule: d.rule, reason: d.reason, analystNote: d.analystNote,
    });
    return {
      specId: sid,
      platforms,
      note: platforms.length < 2 ? 'parity needs at least two platforms' : spec.parity ? undefined : 'spec has no parity block',
      realDiffs: stored.filter((d) => !d.expected).map(view),
      expectedDiffs: stored.filter((d) => d.expected).map(view),
    };
  });
}

// ---------- registration ----------

export function registerJudgeTools(server: McpServer, ctx: Context): void {
  server.registerTool(
    'evidence_list',
    {
      title: 'List evidence for judging',
      description:
        'For one spec on one platform: step outcomes, observations, and every piece of evidence with its absolute path. ' +
        'Accessibility trees and other text evidence are inlined; open screenshots with the Read tool. Runner notes are not included on purpose.',
      inputSchema: {
        ...targetShape,
        stepIds: z.array(z.string().regex(SPEC_ID)).optional().describe("Only these steps, e.g. an assertion's evidence_from"),
        includeText: z.boolean().default(true),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ runId, specId, platform, stepIds, includeText }) => guarded(() => ok({ ...listEvidence(ctx, { runId, specId, platform }, { stepIds, includeText }) })),
  );

  server.registerTool(
    'verdict_set',
    {
      title: 'Record an assertion verdict',
      description:
        'Record pass, fail or inconclusive for one assertion of a spec on one platform. Refused without evidence ids; at least one must come from ' +
        "the assertion's evidence_from steps. When the evidence is not enough to decide, the verdict is inconclusive, never a guessed pass.",
      inputSchema: {
        ...targetShape,
        assertionId: z.string().regex(SPEC_ID),
        verdict: z.enum(VERDICTS),
        confidence: z.number().min(0).max(1),
        reasoning: z.string().min(1).max(4000).describe('What in the evidence supports the verdict'),
        evidenceIds: z.array(z.string().regex(EVIDENCE_ID)).min(1).max(50),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      guarded(() => {
        const v = setVerdict(ctx, input);
        return ok({ assertionId: v.assertionId, platform: v.platform, verdict: v.verdict, confidence: v.confidence });
      }),
  );

  server.registerTool(
    'parity_diff',
    {
      title: 'Compute cross-platform differences',
      description:
        "Align a run's results across platforms by step id and observe key, compare normalized values and step outcomes, and apply the spec's " +
        'expected_differences. Stores the diffs (annotations survive a recompute) and returns { realDiffs[], expectedDiffs[] } per spec, each with a diffId and a one-sentence explanation.',
      inputSchema: { runId: z.string().min(1).max(64), specId: z.string().regex(SPEC_ID).optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ runId, specId }) => guarded(() => ok({ runId, specs: runParity(ctx, runId, specId) })),
  );

  server.registerTool(
    'diff_annotate',
    {
      title: 'Annotate a parity difference',
      description: 'Mark a diff as expected (a legitimate platform difference) or not (a real defect), with a short factual note. Overrides the spec rule for this diff.',
      inputSchema: {
        diffId: z.string().regex(/^df_[0-9a-f]{12}$/),
        expected: z.boolean(),
        note: z.string().min(1).max(2000),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ diffId: id, expected, note }) =>
      guarded(() => {
        const d = ctx.repos().diffs.get(id);
        if (!d) throw new ToolError(`unknown diff id "${id}"`);
        ctx.repos().diffs.annotate(id, expected, note, ctx.now().toISOString());
        return ok({ diffId: id, key: d.key, expected, ruleExpected: d.ruleExpected, note });
      }),
  );
}
