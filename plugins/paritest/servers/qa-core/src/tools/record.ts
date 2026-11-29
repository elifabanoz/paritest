import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Context } from '../context.js';
import { EVIDENCE_KINDS, STEP_STATUSES, type EvidenceKind, type EvidenceRecord, type StepRecord, type StepStatus, type TargetKey } from '../db/repositories.js';
import { normalizeObservation } from '../normalize.js';
import { resolveInsideRoots, toPosixRelative } from '../paths.js';
import { PLATFORM_PATTERN } from '../spec/platform.js';
import { guarded, ok, ToolError } from './result.js';
import { runDirFor } from './run.js';
import { SPEC_ID } from './spec.js';
import { deriveTargetStatus, requireStep, requireTarget } from './target.js';

export const MAX_EVIDENCE_BYTES = 50 * 1024 * 1024;
const TEXT_EXTENSIONS = ['txt', 'json', 'yaml', 'yml', 'md', 'log', 'html', 'xml'] as const;
const EVIDENCE_ID = /^ev_[0-9a-f]{12}$/;

export const targetShape = {
  runId: z.string().min(1).max(64),
  specId: z.string().regex(SPEC_ID),
  platform: z.string().regex(PLATFORM_PATTERN),
};

// ---------- evidence ----------

export interface AttachInput extends TargetKey {
  stepId?: string | undefined;
  kind: EvidenceKind;
  /** Copy this file (must be inside the project folder). */
  path?: string | undefined;
  /** Or store this text / these bytes. */
  text?: string | undefined;
  bytes?: Uint8Array | undefined;
  extension?: string | undefined;
  meta?: Record<string, unknown> | undefined;
}

export function attachEvidence(ctx: Context, input: AttachInput): EvidenceRecord {
  const { spec } = requireTarget(ctx, input);
  if (input.stepId !== undefined) requireStep(spec, input.stepId);
  const sources = [input.path, input.text, input.bytes].filter((v) => v !== undefined).length;
  if (sources !== 1) throw new ToolError('pass exactly one of "path" or "text"');

  const id = `ev_${ctx.randomHex(6)}`;
  const dir = path.join(runDirFor(ctx, input.runId), 'evidence');
  mkdirSync(dir, { recursive: true });

  let ext: string;
  let content: Buffer | undefined;
  let source: string | undefined;
  if (input.path !== undefined) {
    try {
      source = resolveInsideRoots(input.path, ctx.projectDir, [ctx.projectDir]);
    } catch (err) {
      throw new ToolError((err as Error).message);
    }
    const size = statSync(source).size;
    if (size > MAX_EVIDENCE_BYTES) throw new ToolError(`evidence file is larger than ${MAX_EVIDENCE_BYTES} bytes`);
    ext = path.extname(source).slice(1).toLowerCase() || 'bin';
  } else {
    content = input.text !== undefined ? Buffer.from(input.text, 'utf8') : Buffer.from(input.bytes!);
    if (content.byteLength > MAX_EVIDENCE_BYTES) throw new ToolError(`evidence is larger than ${MAX_EVIDENCE_BYTES} bytes`);
    ext = input.extension ?? (input.text !== undefined ? 'txt' : 'bin');
  }
  if (!/^[a-z0-9]{1,8}$/.test(ext)) throw new ToolError(`invalid file extension "${ext}"`);

  const file = path.join(dir, `${id}.${ext}`);
  if (source) copyFileSync(source, file);
  else writeFileSync(file, content!);
  const sha256 = createHash('sha256').update(content ?? readFileSync(file)).digest('hex');

  const record: EvidenceRecord = {
    id,
    runId: input.runId,
    specId: input.specId,
    platform: input.platform,
    stepId: input.stepId ?? null,
    kind: input.kind,
    path: toPosixRelative(runDirFor(ctx, input.runId), file),
    sha256,
    meta: input.meta ?? {},
    createdAt: ctx.now().toISOString(),
  };
  ctx.repos().evidence.insert(record);
  return record;
}

// ---------- steps ----------

export interface StepInput extends TargetKey {
  stepId: string;
  status: StepStatus;
  action?: string | undefined;
  note?: string | undefined;
  evidenceIds: string[];
  durationMs?: number | undefined;
}

export function recordStep(ctx: Context, input: StepInput): { step: StepRecord; targetStatus: string } {
  const { run, spec } = requireTarget(ctx, input);
  requireStep(spec, input.stepId);
  const repos = ctx.repos();

  if (input.status === 'done' && input.evidenceIds.length === 0) {
    throw new ToolError('a step recorded as done needs at least one evidence id (attach a screenshot or accessibility tree first)');
  }
  for (const evId of input.evidenceIds) {
    const ev = repos.evidence.get(evId);
    if (!ev || ev.runId !== input.runId || ev.specId !== input.specId || ev.platform !== input.platform) {
      throw new ToolError(`evidence "${evId}" does not belong to ${input.specId}@${input.platform} in run ${input.runId}`);
    }
  }

  return ctx.db().transaction(() => {
    const step = repos.steps.insert({
      runId: input.runId,
      specId: input.specId,
      platform: input.platform,
      stepId: input.stepId,
      attempt: repos.steps.nextAttempt(input, input.stepId),
      action: input.action ?? null,
      status: input.status,
      startedAt: ctx.now().toISOString(),
      durationMs: input.durationMs ?? null,
      note: input.note ?? null,
      evidenceIds: input.evidenceIds,
    });
    const latest = new Map(repos.steps.forTarget(input).map((s) => [s.stepId, s.status] as const));
    const targetStatus = deriveTargetStatus(spec, latest);
    repos.runs.setTargetStatus(input, targetStatus);
    if (run.status === 'created') repos.runs.setStatus(run.id, 'running');
    return { step, targetStatus };
  });
}

// ---------- observations ----------

export interface ObserveInput extends TargetKey {
  stepId: string;
  key: string;
  rawValue: string | null;
  evidenceId?: string | undefined;
}

export function recordObservation(ctx: Context, input: ObserveInput): { key: string; rawValue: string | null; normalizedValue: string | null; type: string } {
  const { spec } = requireTarget(ctx, input);
  const step = requireStep(spec, input.stepId);
  const def = step.observe?.[input.key];
  if (!def) {
    throw new ToolError(`step "${input.stepId}" does not observe "${input.key}"`, { observeKeys: Object.keys(step.observe ?? {}) });
  }
  if (input.evidenceId !== undefined) {
    const ev = ctx.repos().evidence.get(input.evidenceId);
    if (!ev || ev.runId !== input.runId || ev.specId !== input.specId || ev.platform !== input.platform) {
      throw new ToolError(`evidence "${input.evidenceId}" does not belong to this target`);
    }
  }
  const normalizedValue = normalizeObservation(def.type, input.rawValue);
  ctx.repos().observations.upsert({
    runId: input.runId,
    specId: input.specId,
    platform: input.platform,
    stepId: input.stepId,
    key: input.key,
    rawValue: input.rawValue,
    normalizedValue,
    evidenceId: input.evidenceId ?? null,
  });
  return { key: input.key, rawValue: input.rawValue, normalizedValue, type: def.type };
}

// ---------- registration ----------

export function registerRecordTools(server: McpServer, ctx: Context): void {
  server.registerTool(
    'evidence_attach',
    {
      title: 'Attach evidence to a run target',
      description:
        'Store a piece of evidence (screenshot, accessibility tree, console, network, logcat, video, observation) for one spec on one platform. ' +
        'Pass a file path inside the project (copied into the run folder) or inline text. Returns { evidenceId, path, sha256 }. ' +
        'Screenshots and snapshots taken through driver_call are attached automatically.',
      inputSchema: {
        ...targetShape,
        stepId: z.string().regex(SPEC_ID).optional(),
        kind: z.enum(EVIDENCE_KINDS),
        path: z.string().min(1).optional(),
        text: z.string().max(MAX_EVIDENCE_BYTES).optional(),
        extension: z.enum(TEXT_EXTENSIONS).optional().describe('File extension for inline text (default txt)'),
        meta: z.record(z.string(), z.unknown()).optional().describe('Free-form metadata, e.g. { "phase": "before" }'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) =>
      guarded(() => {
        const e = attachEvidence(ctx, input);
        return ok({ evidenceId: e.id, kind: e.kind, path: e.path, sha256: e.sha256 });
      }),
  );

  server.registerTool(
    'step_record',
    {
      title: 'Record a step outcome',
      description:
        'Record whether a spec step could be performed on this platform (done, blocked, error, skipped). This is NOT a pass/fail verdict. ' +
        'done requires at least one evidence id. Attempts are numbered automatically; the target status is derived from the latest attempt per step. ' +
        'Returns { attempt, targetStatus }.',
      inputSchema: {
        ...targetShape,
        stepId: z.string().regex(SPEC_ID),
        status: z.enum(STEP_STATUSES),
        action: z.string().max(200).optional().describe('What was done, e.g. "tap upgrade-button"'),
        note: z.string().max(4000).optional().describe('Why a step was blocked, or other short facts'),
        evidenceIds: z.array(z.string().regex(EVIDENCE_ID)).max(50).default([]),
        durationMs: z.number().int().min(0).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) =>
      guarded(() => {
        const { step, targetStatus } = recordStep(ctx, input);
        return ok({ stepId: step.stepId, attempt: step.attempt, status: step.status, targetStatus });
      }),
  );

  server.registerTool(
    'observe',
    {
      title: 'Record an observed value',
      description:
        "Record a value the spec's `observe` block asks for (price, text, presence, ...). qa-core normalizes it per the observation type " +
        '(currency and amount, whitespace, present/absent) so platforms can be compared. Pass rawValue null when the element is absent. ' +
        'Returns { key, rawValue, normalizedValue }.',
      inputSchema: {
        ...targetShape,
        stepId: z.string().regex(SPEC_ID),
        key: z.string().regex(/^[a-z][a-z0-9_]*$/),
        rawValue: z.string().max(10_000).nullable(),
        evidenceId: z.string().regex(EVIDENCE_ID).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => guarded(() => ok({ ...recordObservation(ctx, input) })),
  );
}
