import { mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Context } from '../context.js';
import type { RunMode, RunRecord, TargetRecord } from '../db/repositories.js';
import { newRunId } from '../ids.js';
import { anyPlatformCovers, PLATFORM_PATTERN } from '../spec/platform.js';
import { loadSpec } from '../spec/store.js';
import type { DriverGateway } from '../driver/gateway.js';
import { runParity } from './judge.js';
import { guarded, ok, ToolError } from './result.js';

export const RUN_MODES = ['agentic', 'replay', 'explore'] as const satisfies readonly RunMode[];
const SPEC_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface RunCreateInput {
  specIds: string[];
  platforms: string[];
  mode: RunMode;
}

export interface SkippedTarget {
  specId: string;
  platform: string;
  reason: string;
}

export interface RunCreateResult {
  runId: string;
  mode: RunMode;
  status: 'created';
  createdAt: string;
  runDir: string;
  targets: Pick<TargetRecord, 'specId' | 'platform' | 'status'>[];
  skipped: SkippedTarget[];
  parallel: ParallelChoice;
}

// ---------- parallelism ----------

/** Six isolated browsers together used ~3.2 GB (M2 working sets: Chrome ~646 MB, WebKit ~305 MB, Chromium ~629 MB; two of each). */
export const PARALLEL_FULL = 6;
export const PARALLEL_REDUCED = 4;
export const PARALLEL_FULL_MEMORY_BYTES = 3.2 * 1024 ** 3;

export interface ParallelChoice {
  /** How many targets (runner + oracle, each with its own browser) the run workflow starts at once. */
  max: number;
  freeMemoryGb: number;
  reason: string;
}

/** 6 targets at once when free memory can hold six browsers, else 4. */
export function chooseParallel(freeBytes: number = os.freemem()): ParallelChoice {
  const gb = (b: number) => Math.round((b / 1024 ** 3) * 10) / 10;
  const freeMemoryGb = gb(freeBytes);
  return freeBytes >= PARALLEL_FULL_MEMORY_BYTES
    ? { max: PARALLEL_FULL, freeMemoryGb, reason: `${freeMemoryGb} GB free memory >= ${gb(PARALLEL_FULL_MEMORY_BYTES)} GB that ${PARALLEL_FULL} browsers need` }
    : { max: PARALLEL_REDUCED, freeMemoryGb, reason: `only ${freeMemoryGb} GB free memory, under the ${gb(PARALLEL_FULL_MEMORY_BYTES)} GB that ${PARALLEL_FULL} browsers need` };
}

function duplicates(values: readonly string[]): string[] {
  return [...new Set(values.filter((v, i) => values.indexOf(v) !== i))];
}

export function runDirFor(ctx: Context, runId: string): string {
  return path.join(ctx.dataDir, 'runs', runId);
}

/**
 * Creates a run with one queued target per (spec x platform) the spec supports.
 * Combinations a spec does not declare are returned in `skipped`; a run with no targets is rejected.
 */
export function createRun(ctx: Context, input: RunCreateInput, freeMemoryBytes: number = os.freemem()): RunCreateResult {
  const dupSpecs = duplicates(input.specIds);
  const dupPlatforms = duplicates(input.platforms);
  if (dupSpecs.length || dupPlatforms.length) {
    throw new ToolError('duplicate values in input', { specIds: dupSpecs, platforms: dupPlatforms });
  }

  const { specs, runs } = ctx.repos();
  const found = specs.getMany(input.specIds);
  const missing = input.specIds.filter((id) => !found.some((s) => s.id === id));
  if (missing.length) {
    throw new ToolError(`unknown spec ids: ${missing.join(', ')}. Save specs with spec_save first.`, { missing });
  }

  const targets: Omit<TargetRecord, 'runId'>[] = [];
  const skipped: SkippedTarget[] = [];
  for (const spec of found) {
    for (const platform of input.platforms) {
      if (anyPlatformCovers(spec.platforms, platform)) {
        targets.push({ specId: spec.id, platform, deviceId: null, status: 'queued' });
      } else {
        skipped.push({ specId: spec.id, platform, reason: `spec declares platforms [${spec.platforms.join(', ')}]` });
      }
    }
  }
  if (targets.length === 0) {
    throw new ToolError('no spec supports any of the requested platforms', { skipped });
  }

  const now = ctx.now();
  const runId = newRunId(now, ctx.randomHex(3));
  const run: RunRecord = {
    id: runId,
    createdAt: now.toISOString(),
    mode: input.mode,
    status: 'created',
    specIds: input.specIds,
    platforms: input.platforms,
    finishedAt: null,
  };

  const runDir = runDirFor(ctx, runId);
  mkdirSync(path.join(runDir, 'evidence'), { recursive: true });
  try {
    runs.create(run, targets);
  } catch (err) {
    rmSync(runDir, { recursive: true, force: true });
    throw err;
  }

  return {
    runId,
    mode: run.mode,
    status: 'created',
    createdAt: run.createdAt,
    runDir,
    targets: targets.map(({ specId, platform, status }) => ({ specId, platform, status })),
    skipped,
    parallel: chooseParallel(freeMemoryBytes),
  };
}

export function registerRunTools(server: McpServer, ctx: Context): void {
  server.registerTool(
    'run_create',
    {
      title: 'Create a paritest run',
      description:
        'Create a run for saved specs on the given platforms (web, android, ios, or platform:profile such as web:iphone-webkit). ' +
        'Creates one queued target per (spec x platform) the spec declares and the run folder .paritest/runs/<runId>/. ' +
        'Returns { runId, runDir, targets[], skipped[], parallel: { max, freeMemoryGb, reason } }; parallel is how many targets ' +
        'can run at once on this machine (6 when free memory holds six browsers, else 4).',
      inputSchema: {
        specIds: z.array(z.string().regex(SPEC_ID)).min(1).max(200).describe('Ids of saved specs'),
        platforms: z.array(z.string().regex(PLATFORM_PATTERN)).min(1).max(20).describe('Platforms, e.g. ["web", "android"]'),
        mode: z.enum(RUN_MODES).default('agentic').describe('agentic (LLM runners), replay (exported scripts) or explore'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => guarded(() => ok({ ...createRun(ctx, input) })),
  );
}

// ---------- status / finish ----------

export interface TargetSummary {
  specId: string;
  platform: string;
  status: string;
  steps: Record<string, number>;
  stepsTotal: number;
  evidence: number;
  observations: number;
}

export function runStatus(ctx: Context, runId: string) {
  const repos = ctx.repos();
  const run = repos.runs.get(runId);
  if (!run) throw new ToolError(`unknown run id "${runId}"`);
  const targets: TargetSummary[] = repos.runs.targets(runId).map((t) => {
    const steps = repos.steps.forTarget(t);
    const latest = new Map(steps.map((s) => [s.stepId, s.status] as const));
    const counts: Record<string, number> = {};
    for (const s of latest.values()) counts[s] = (counts[s] ?? 0) + 1;
    let stepsTotal = 0;
    try {
      stepsTotal = loadSpec(ctx, t.specId).spec.steps.length;
    } catch {
      stepsTotal = latest.size;
    }
    return {
      specId: t.specId,
      platform: t.platform,
      status: t.status,
      steps: counts,
      stepsTotal,
      evidence: repos.evidence.forTarget(t).length,
      observations: repos.observations.forTarget(t).length,
    };
  });
  return { runId, mode: run.mode, status: run.status, createdAt: run.createdAt, finishedAt: run.finishedAt, runDir: runDirFor(ctx, runId), targets };
}

export async function finishRun(ctx: Context, runId: string, gateway?: DriverGateway) {
  const repos = ctx.repos();
  const run = repos.runs.get(runId);
  if (!run) throw new ToolError(`unknown run id "${runId}"`);
  const releasedLeases = gateway ? await gateway.releaseRun(runId) : [];
  if (run.status !== 'finished') repos.runs.setStatus(runId, 'finished', ctx.now().toISOString());
  // Parity is deterministic: compute it for every run (replays too). Analyst annotations survive.
  let parityError: string | undefined;
  try {
    runParity(ctx, runId);
  } catch (err) {
    parityError = err instanceof Error ? err.message : String(err);
  }
  const status = runStatus(ctx, runId);
  const incomplete = status.targets.filter((t) => t.status === 'queued' || t.status === 'running').map((t) => `${t.specId}@${t.platform}`);
  const diffs = repos.diffs.forRun(runId);
  return {
    ...status,
    incompleteTargets: incomplete,
    releasedLeases,
    parity: { realDiffs: diffs.filter((d) => !d.expected).length, expectedDiffs: diffs.filter((d) => d.expected).length, ...(parityError ? { error: parityError } : {}) },
  };
}

export function registerRunStatusTools(server: McpServer, ctx: Context, gateway?: DriverGateway): void {
  const runIdShape = { runId: z.string().min(1).max(64) };
  server.registerTool(
    'run_status',
    {
      title: 'Show run status',
      description: 'Return a run with every target: status, latest step outcomes by status, evidence and observation counts.',
      inputSchema: runIdShape,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ runId }) => guarded(() => ok({ ...runStatus(ctx, runId) })),
  );
  server.registerTool(
    'run_finish',
    {
      title: 'Finish a run',
      description: 'Mark a run as finished so it can no longer be changed, release any lease of the run that is still active, and compute its parity diffs (deterministic, also for replay runs; analyst annotations are kept). Returns the final status, targets that never completed, the leases it released and the diff counts.',
      inputSchema: runIdShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ runId }) => guarded(async () => ok({ ...(await finishRun(ctx, runId, gateway)) })),
  );
}
