import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Context } from '../context.js';
import type { RunMode, RunRecord, TargetRecord } from '../db/repositories.js';
import { newRunId } from '../ids.js';
import { anyPlatformCovers, PLATFORM_PATTERN } from '../spec/platform.js';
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
export function createRun(ctx: Context, input: RunCreateInput): RunCreateResult {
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
        'Returns { runId, runDir, targets[], skipped[] }.',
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
