import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Context } from './context.js';
import { DriverGateway } from './driver/gateway.js';
import { parseAllowedHosts } from './driver/hosts.js';
import { createMobileFactory, pinMobileArgs } from './driver/mobile.js';
import { createPlaywrightFactory, pinPlaywrightArgs } from './driver/playwright.js';
import { basePlatform } from './spec/platform.js';
import { registerDeviceTools } from './tools/device.js';
import { registerJudgeTools } from './tools/judge.js';
import { registerRecordTools } from './tools/record.js';
import { registerReportTools } from './tools/report.js';
import { registerRunStatusTools, registerRunTools } from './tools/run.js';
import { registerSpecTools } from './tools/spec.js';

export const SERVER_NAME = 'qa-core';
export const SERVER_VERSION = '0.1.0';

/** The production gateway: Playwright MCP per web lease, allowedHosts from the plugin config. */
export function createDefaultGateway(ctx: Context, env: NodeJS.ProcessEnv = process.env): DriverGateway {
  const allowedHosts = parseAllowedHosts(env.PARITEST_ALLOWED_HOSTS);
  const usable = (v: string | undefined) => (v && v.trim() && !/\$\{/.test(v) ? v.trim() : undefined);
  const webDriver = usable(env.PARITEST_WEB_DRIVER);
  // ${CLAUDE_PLUGIN_DATA}: pinned drivers are installed here once and started with node.
  const dataDir = usable(env.PARITEST_PLUGIN_DATA) ?? usable(env.CLAUDE_PLUGIN_DATA);
  const mobileDriver = usable(env.PARITEST_MOBILE_DRIVER);
  const web = createPlaywrightFactory({ ...(webDriver ? { packageSpec: webDriver } : {}), dataDir, log: ctx.log });
  const mobile = createMobileFactory({ ...(mobileDriver ? { packageSpec: mobileDriver } : {}), dataDir, log: ctx.log, env });
  return new DriverGateway(ctx, {
    factory: (launch) => (basePlatform(launch.platform) === 'web' ? web(launch) : mobile(launch)),
    allowedHosts,
    pinArgs: (lease, tool, args) => (basePlatform(lease.platform) === 'web' ? pinPlaywrightArgs(lease, tool, args) : pinMobileArgs(lease, tool, args)),
  });
}

export function createServer(ctx: Context, gateway: DriverGateway = createDefaultGateway(ctx)): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'paritest qa-core holds all QA state (specs, runs, devices, steps, evidence, verdicts, parity diffs). ' +
        'Agents pass ids (runId, specId, evidenceId) between each other instead of long text. ' +
        'Drive devices only through driver_call on a lease; never decide pass/fail while running a spec.',
    },
  );
  registerSpecTools(server, ctx);
  registerRunTools(server, ctx);
  registerRunStatusTools(server, ctx, gateway);
  registerDeviceTools(server, ctx, gateway);
  registerRecordTools(server, ctx);
  registerJudgeTools(server, ctx);
  registerReportTools(server, ctx);
  return server;
}
