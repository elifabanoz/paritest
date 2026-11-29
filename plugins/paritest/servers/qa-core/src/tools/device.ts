import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Context } from '../context.js';
import { DEFAULT_TTL_SEC, type DriverGateway } from '../driver/gateway.js';
import { WEB_PROFILES } from '../driver/profiles.js';
import { PLATFORM_PATTERN, basePlatform } from '../spec/platform.js';
import { guarded, ok, ToolError } from './result.js';
import { SPEC_ID } from './spec.js';

export const SUPPORTED_PLATFORMS = ['web'] as const;

function requireSupported(platform: string): void {
  const base = basePlatform(platform);
  if (base !== 'web') throw new ToolError(`platform "${base}" is not supported yet (web only in v0.1; Android lands in v0.2)`);
  if (platform !== 'web' && !WEB_PROFILES[platform]) {
    throw new ToolError(`unknown web profile "${platform}"`, { profiles: ['web', ...Object.keys(WEB_PROFILES)] });
  }
}

export function registerDeviceTools(server: McpServer, ctx: Context, gateway: DriverGateway): void {
  server.registerTool(
    'device_list',
    {
      title: 'List devices and browser profiles',
      description: 'List what can be leased per platform. Web browsers are isolated per lease, so any number can run side by side.',
      inputSchema: { platform: z.enum(['web', 'android', 'ios']).optional() },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ platform }) =>
      guarded(() => {
        const web = [
          { platform: 'web', deviceId: 'web (alias of web:desktop-chrome)', available: true, concurrent: true },
          ...Object.entries(WEB_PROFILES).map(([p, prof]) => ({ platform: p, deviceId: prof.label, available: true, concurrent: true })),
        ];
        const devices = platform && platform !== 'web' ? [] : web;
        const notes = platform && platform !== 'web' ? [`${platform} devices land in a later milestone`] : [];
        return ok({ devices, activeLeases: gateway.active(), notes });
      }),
  );

  server.registerTool(
    'device_lease',
    {
      title: 'Lease a device for a run',
      description:
        'Lease a device or isolated browser for one platform of a run. Starts a dedicated driver process for this lease. ' +
        'A device can have only one active lease. Each driver_call extends the lease by ttlSec. Returns { leaseId, deviceId, expiresAt }.',
      inputSchema: {
        runId: z.string().min(1).max(64),
        platform: z.string().regex(PLATFORM_PATTERN),
        deviceId: z.string().min(1).max(200).optional(),
        ttlSec: z.number().int().min(30).max(6 * 3600).default(DEFAULT_TTL_SEC),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) =>
      guarded(async () => {
        requireSupported(input.platform);
        return ok({ ...(await gateway.lease(input)) });
      }),
  );

  server.registerTool(
    'device_release',
    {
      title: 'Release a lease',
      description: 'Release a lease and stop its driver process. Always release leases when a run ends, also after failures.',
      inputSchema: { leaseId: z.string().min(1).max(64) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ leaseId }) => guarded(async () => ok({ released: await gateway.release(leaseId) })),
  );

  server.registerTool(
    'driver_tools',
    {
      title: 'List driver tools for a lease',
      description: "List the leased driver's tools with their input schemas. Read this before calling driver_call: tool names come from the pinned driver version.",
      inputSchema: { leaseId: z.string().min(1).max(64) },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ leaseId }) =>
      guarded(async () => {
        const tools = await gateway.tools(leaseId);
        return ok({ leaseId, tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
      }),
  );

  server.registerTool(
    'driver_call',
    {
      title: 'Call a driver tool through the gateway',
      description:
        'Call one tool of the leased driver (names from driver_tools). Pass specId and stepId so the call is traced to the step and its ' +
        'screenshots and accessibility snapshots are attached as evidence automatically (their evidence ids are appended to the result). ' +
        'Navigation outside allowedHosts is refused.',
      inputSchema: {
        leaseId: z.string().min(1).max(64),
        tool: z.string().min(1).max(100),
        args: z.record(z.string(), z.unknown()).default({}),
        specId: z.string().regex(SPEC_ID).optional(),
        stepId: z.string().regex(SPEC_ID).optional(),
        phase: z.enum(['before', 'after', 'observe']).optional().describe('Tag for auto-attached evidence'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ leaseId, tool, args, specId, stepId, phase }) =>
      guarded(async () => gateway.call(leaseId, tool, args, { specId, stepId, phase })),
  );
}
