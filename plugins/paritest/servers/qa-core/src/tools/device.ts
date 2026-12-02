import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Context } from '../context.js';
import { DEFAULT_TTL_SEC, type DriverGateway } from '../driver/gateway.js';
import { listAndroidDevices, type AndroidDevice } from '../driver/android.js';
import { WEB_PROFILES } from '../driver/profiles.js';
import { PLATFORM_PATTERN, basePlatform } from '../spec/platform.js';
import { guarded, ok, ToolError } from './result.js';
import { SPEC_ID } from './spec.js';

export const SUPPORTED_PLATFORMS = ['web', 'android'] as const;

function requireSupported(platform: string): void {
  const base = basePlatform(platform);
  if (base === 'ios') throw new ToolError('iOS runs on CI (macOS) and is imported with run_import; it cannot be leased locally yet');
  if (base === 'android' && platform !== 'android') throw new ToolError('Android has no profiles; lease "android" and pick a device with deviceId');
  if (base === 'web' && platform !== 'web' && !WEB_PROFILES[platform]) {
    throw new ToolError(`unknown web profile "${platform}"`, { profiles: ['web', ...Object.keys(WEB_PROFILES)] });
  }
}

/** The device for an Android lease: the one asked for, or the first attached device that is free. */
export async function pickAndroidDevice(ctx: Context, requested: string | undefined, list: () => Promise<AndroidDevice[]> = () => listAndroidDevices()): Promise<string> {
  const devices = await list();
  if (requested) {
    if (!devices.some((d) => d.deviceId === requested)) {
      throw new ToolError(`Android device "${requested}" is not attached`, { attached: devices.map((d) => d.deviceId) });
    }
    return requested;
  }
  if (devices.length === 0) {
    throw new ToolError('no Android device or emulator is attached. Start one, e.g. "emulator -avd Pixel_7" from the Android SDK, or connect a phone with USB debugging, then retry.');
  }
  const now = ctx.now().toISOString();
  ctx.repos().leases.releaseExpired(now);
  const free = devices.find((d) => !ctx.repos().leases.activeForDevice(d.deviceId));
  if (!free) throw new ToolError('every attached Android device is leased', { leased: devices.map((d) => d.deviceId) });
  return free.deviceId;
}

export function registerDeviceTools(server: McpServer, ctx: Context, gateway: DriverGateway): void {
  server.registerTool(
    'device_list',
    {
      title: 'List devices and browser profiles',
      description: 'List what can be leased per platform: web profiles (isolated per lease, any number side by side) and attached Android devices and emulators (one lease each).',
      inputSchema: { platform: z.enum(['web', 'android', 'ios']).optional() },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ platform }) =>
      guarded(async () => {
        const web = [
          { platform: 'web', deviceId: 'web (alias of web:desktop-chrome)', available: true, concurrent: true },
          ...Object.entries(WEB_PROFILES).map(([p, prof]) => ({ platform: p, deviceId: prof.label, available: true, concurrent: true })),
        ];
        const android = !platform || platform === 'android'
          ? (await listAndroidDevices()).map((d) => {
              const lease = ctx.repos().leases.activeForDevice(d.deviceId);
              return { platform: 'android', deviceId: d.deviceId, model: d.model, emulator: d.emulator, available: !lease, ...(lease ? { leasedBy: lease.leaseId } : {}) };
            })
          : [];
        const devices = [...(!platform || platform === 'web' ? web : []), ...android];
        const notes = [
          ...((!platform || platform === 'android') && android.length === 0 ? ['no Android device attached (adb devices is empty)'] : []),
          ...(!platform || platform === 'ios' ? ['iOS runs on CI and is imported with run_import'] : []),
        ];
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
        const deviceId = basePlatform(input.platform) === 'android' ? await pickAndroidDevice(ctx, input.deviceId) : input.deviceId;
        return ok({ ...(await gateway.lease({ ...input, deviceId })) });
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

  server.registerTool(
    'driver_capture',
    {
      title: 'Capture the screen: screenshot and accessibility tree in one call',
      description:
        "Take a screenshot and read the accessibility tree of the leased browser or device in one call (web: browser_take_screenshot + browser_snapshot; " +
        'android: mobile_take_screenshot + mobile_list_elements_on_screen). Both are stored as evidence for the step; the result has the tree text and ' +
        'one line "[paritest] attached as evidence: ev_… (screenshot), ev_… (a11y_tree)". The screenshot itself is not returned.',
      inputSchema: {
        leaseId: z.string().min(1).max(64),
        specId: z.string().regex(SPEC_ID),
        stepId: z.string().regex(SPEC_ID),
        phase: z.enum(['before', 'after', 'observe']).default('after').describe('Tag for the evidence'),
        screenshot: z.boolean().default(true),
        tree: z.boolean().default(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ leaseId, specId, stepId, phase, screenshot, tree }) =>
      guarded(async () => gateway.capture(leaseId, { specId, stepId, phase }, { screenshot, tree })),
  );
}
