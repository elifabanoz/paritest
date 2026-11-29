import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Context } from '../context.js';
import { FINDING_CATEGORIES, FINDING_SEVERITIES } from '../db/repositories.js';
import { resolveInsideRoots } from '../paths.js';
import { exportReplay } from '../replay/export.js';
import { importMaestro, importPlaywrightJson } from '../replay/import.js';
import { flakeScore, runReplay, type ReplayDeps } from '../replay/run.js';
import { PLATFORM_PATTERN } from '../spec/platform.js';
import { guarded, ok, ToolError } from './result.js';
import { runDirFor } from './run.js';
import { SPEC_ID } from './spec.js';

const runIdShape = z.string().min(1).max(64);

function insideProject(ctx: Context, p: string, what: string): string {
  try {
    return resolveInsideRoots(p, ctx.projectDir, [ctx.projectDir]);
  } catch (err) {
    throw new ToolError(`${what}: ${(err as Error).message}`);
  }
}

export function registerReplayTools(server: McpServer, ctx: Context, deps: ReplayDeps): void {
  server.registerTool(
    'replay_export',
    {
      title: 'Export an LLM-free replay',
      description:
        'Compile a spec into a replay: a Playwright test for web profiles, a Maestro flow for android. Uses the spec for actions, values and ' +
        'expectations and the run trace for locators of steps without a target. Writes to the run folder and to .paritest/replay/<web|android>/ ' +
        '(the stable place regress runs use). Returns the file paths.',
      inputSchema: {
        runId: runIdShape,
        specId: z.string().regex(SPEC_ID),
        platform: z.string().regex(PLATFORM_PATTERN),
        baseUrl: z.string().url().optional().describe('Web: default base URL (else the origin the run navigated to)'),
        appId: z.string().min(1).max(200).optional().describe('Android: the app package name'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => guarded(() => ok({ ...exportReplay(ctx, input) })),
  );

  server.registerTool(
    'replay_run',
    {
      title: 'Run replays without an LLM',
      description:
        "Run the exported replays for a run's targets on one platform (Playwright test for web profiles, Maestro for android), import the results " +
        'into the run as steps, screenshots and observations, and retry failed targets once: a target that fails and then passes unchanged is flaky. ' +
        'Records every outcome in the flake history. Returns per target { outcome, attempts, flaky, failedStep, error }.',
      inputSchema: {
        runId: runIdShape,
        platform: z.string().regex(PLATFORM_PATTERN),
        specIds: z.array(z.string().regex(SPEC_ID)).optional(),
        baseUrl: z.string().url().optional().describe('Web: overrides the base URL baked into the replay'),
        deviceId: z.string().min(1).max(200).optional().describe('Android: device serial (see device_list)'),
        retryFailed: z.boolean().default(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => guarded(async () => ok({ runId: input.runId, platform: input.platform, targets: await runReplay(ctx, input, deps) })),
  );

  server.registerTool(
    'run_import',
    {
      title: 'Import replay or CI results into a run',
      description:
        'Import results produced elsewhere (e.g. a CI job) into a run: a Playwright JSON report, or a Maestro output folder (with paritest-after-<step> ' +
        'screenshots and an optional JUnit file) for one spec. The run needs matching targets (run_create). Paths must be inside the project.',
      inputSchema: {
        runId: runIdShape,
        platform: z.string().regex(PLATFORM_PATTERN),
        format: z.enum(['playwright-json', 'maestro']),
        reportPath: z.string().min(1).describe('playwright-json: the report file; maestro: the output folder'),
        specId: z.string().regex(SPEC_ID).optional().describe('maestro: the spec the flow belongs to'),
        junitPath: z.string().min(1).optional().describe('maestro: optional JUnit report'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) =>
      guarded(() => {
        const report = insideProject(ctx, input.reportPath, 'reportPath');
        if (input.format === 'playwright-json') {
          return ok({ runId: input.runId, targets: importPlaywrightJson(ctx, input.runId, report, { onlyPlatform: input.platform }) });
        }
        if (!input.specId) throw new ToolError('maestro imports need specId');
        if (!statSync(report).isDirectory()) throw new ToolError('maestro reportPath must be the output folder');
        const junit = input.junitPath ? insideProject(ctx, input.junitPath, 'junitPath') : undefined;
        return ok({ runId: input.runId, targets: [importMaestro(ctx, { runId: input.runId, specId: input.specId, platform: input.platform, junitPath: junit, artifactsDir: report })] });
      }),
  );

  server.registerTool(
    'flake_score',
    {
      title: 'Flakiness of a spec',
      description: 'Pass, fail and flaky counts and rates over the recent replay history of a spec (optionally per platform and step), with the steps seen flaking.',
      inputSchema: { specId: z.string().regex(SPEC_ID), platform: z.string().regex(PLATFORM_PATTERN).optional(), stepId: z.string().regex(SPEC_ID).optional() },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ specId, platform, stepId }) => guarded(() => ok({ ...flakeScore(ctx, specId, platform, stepId) })),
  );

  server.registerTool(
    'finding_create',
    {
      title: 'Record a triage finding',
      description:
        'Record a triaged finding for a run: category (product_bug, test_bug, environment, flaky), severity, a short title and a Markdown bug report ' +
        'with repro steps, linked to verdict assertion ids and diff ids. Findings appear in the reports. Returns { findingId }.',
      inputSchema: {
        runId: runIdShape,
        category: z.enum(FINDING_CATEGORIES),
        severity: z.enum(FINDING_SEVERITIES),
        title: z.string().min(1).max(200),
        bodyMd: z.string().min(1).max(20_000),
        linkedVerdicts: z.array(z.string().max(200)).max(50).default([]),
        linkedDiffs: z.array(z.string().regex(/^df_[0-9a-f]{12}$/)).max(50).default([]),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) =>
      guarded(() => {
        if (!ctx.repos().runs.get(input.runId)) throw new ToolError(`unknown run id "${input.runId}"`);
        for (const d of input.linkedDiffs) if (!ctx.repos().diffs.get(d)) throw new ToolError(`unknown diff id "${d}"`);
        const id = `fd_${ctx.randomHex(6)}`;
        ctx.repos().findings.insert({ id, ...input, createdAt: ctx.now().toISOString() });
        mkdirSync(path.join(runDirFor(ctx, input.runId)), { recursive: true });
        return ok({ findingId: id, category: input.category, severity: input.severity });
      }),
  );
}
