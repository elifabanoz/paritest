import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Context } from './context.js';
import { DriverGateway } from './driver/gateway.js';
import { parseAllowedHosts } from './driver/hosts.js';
import { DriverInstaller } from './driver/install.js';
import { createMobileFactory, pinMobileArgs } from './driver/mobile.js';
import { createPlaywrightFactory, pinPlaywrightArgs } from './driver/playwright.js';
import type { ReplayDeps } from './replay/run.js';
import { basePlatform } from './spec/platform.js';
import { registerDeviceTools } from './tools/device.js';
import { registerJudgeTools } from './tools/judge.js';
import { registerRecordTools } from './tools/record.js';
import { registerReplayTools } from './tools/replay.js';
import { registerReportTools } from './tools/report.js';
import { registerRunStatusTools, registerRunTools } from './tools/run.js';
import { registerSpecTools } from './tools/spec.js';

export const SERVER_NAME = 'qa-core';
export const SERVER_VERSION = '0.4.1';

const usable = (v: string | undefined) => (v && v.trim() && !/\$\{/.test(v) ? v.trim() : undefined);

/** Everything that runs outside qa-core: driver MCPs per lease and the LLM-free replay runners. */
export interface Runtime {
  gateway: DriverGateway;
  replay: ReplayDeps;
}

export function createDefaultRuntime(ctx: Context, env: NodeJS.ProcessEnv = process.env): Runtime {
  const allowedHosts = parseAllowedHosts(env.PARITEST_ALLOWED_HOSTS);
  // ${CLAUDE_PLUGIN_DATA}: pinned drivers and replay runners are installed here once and started with node.
  const dataDir = usable(env.PARITEST_PLUGIN_DATA) ?? usable(env.CLAUDE_PLUGIN_DATA);
  const installer = dataDir ? new DriverInstaller({ dataDir, log: ctx.log }) : undefined;
  const webDriver = usable(env.PARITEST_WEB_DRIVER);
  const mobileDriver = usable(env.PARITEST_MOBILE_DRIVER);
  const web = createPlaywrightFactory({ ...(webDriver ? { packageSpec: webDriver } : {}), dataDir, ...(installer ? { installer } : {}), log: ctx.log });
  const mobile = createMobileFactory({ ...(mobileDriver ? { packageSpec: mobileDriver } : {}), dataDir, ...(installer ? { installer } : {}), log: ctx.log, env });
  const gateway = new DriverGateway(ctx, {
    factory: (launch) => (basePlatform(launch.platform) === 'web' ? web(launch) : mobile(launch)),
    allowedHosts,
    pinArgs: (lease, tool, args) => (basePlatform(lease.platform) === 'web' ? pinPlaywrightArgs(lease, tool, args) : pinMobileArgs(lease, tool, args)),
  });
  return { gateway, replay: { installer, log: ctx.log, lockRoot: path.join(dataDir ?? os.tmpdir(), dataDir ? 'locks' : 'paritest-locks') } };
}

/** @deprecated kept for tests: the gateway part of the default runtime. */
export function createDefaultGateway(ctx: Context, env: NodeJS.ProcessEnv = process.env): DriverGateway {
  return createDefaultRuntime(ctx, env).gateway;
}

export function createServer(ctx: Context, runtime: Runtime = createDefaultRuntime(ctx)): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'paritest qa-core holds all QA state (specs, runs, devices, steps, evidence, verdicts, parity diffs, replays, flake history, findings). ' +
        'Agents pass ids (runId, specId, evidenceId) between each other instead of long text. ' +
        'Drive devices only through driver_call on a lease; never decide pass/fail while running a spec.',
    },
  );
  registerSpecTools(server, ctx);
  registerRunTools(server, ctx);
  registerRunStatusTools(server, ctx, runtime.gateway);
  registerDeviceTools(server, ctx, runtime.gateway);
  registerRecordTools(server, ctx);
  registerJudgeTools(server, ctx);
  registerReplayTools(server, ctx, runtime.replay);
  registerReportTools(server, ctx);
  return server;
}
