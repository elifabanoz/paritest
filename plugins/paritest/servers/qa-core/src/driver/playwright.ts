// Starts one @playwright/mcp child per lease (ARCHITECTURE §5.0) and speaks MCP to it.
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { DriverFactory, DriverLaunch, DriverSession, LeaseInfo } from './gateway.js';
import { webProfile } from './profiles.js';

export const DEFAULT_WEB_DRIVER = '@playwright/mcp@0.0.86';
const CLOSE_TIMEOUT_MS = 3000;

/** Driver packages must be pinned to an exact version; a moving tag would change tool names under the runners. */
export function assertPinned(spec: string): string {
  if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(spec)) {
    throw new Error(`driver package "${spec}" must be pinned to an exact version, e.g. ${DEFAULT_WEB_DRIVER}`);
  }
  return spec;
}

/** npx is a .cmd shim on Windows (the SDK spawns it through cross-spawn). */
export const npxCommand = (platform: NodeJS.Platform = process.platform): string => (platform === 'win32' ? 'npx.cmd' : 'npx');

export function playwrightArgs(packageSpec: string, launch: Pick<DriverLaunch, 'platform' | 'outputDir'>): string[] {
  const profile = webProfile(launch.platform);
  const args = [
    '-y',
    assertPinned(packageSpec),
    '--isolated',
    '--headless',
    '--browser', profile.browser,
    '--output-dir', launch.outputDir,
    // Action tools would otherwise write a snapshot file after every call; runners snapshot explicitly.
    '--snapshot-mode', 'none',
    // browser_generate_locator, browser_verify_* help runners resolve testIds and check expectations.
    '--caps', 'testing',
  ];
  if (profile.device) args.push('--device', profile.device);
  return args;
}

/** With `filename`, Playwright MCP saves to its cwd and returns no image, so the gateway could not keep the evidence. */
export function pinPlaywrightArgs(_lease: LeaseInfo, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if ((tool === 'browser_take_screenshot' || tool === 'browser_snapshot') && 'filename' in args) {
    const { filename: _f, ...rest } = args;
    return rest;
  }
  return args;
}

function killTree(pid: number): void {
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // already gone
  }
}

export interface PlaywrightFactoryOptions {
  packageSpec?: string;
  log?: (message: string) => void;
}

export function createPlaywrightFactory(options: PlaywrightFactoryOptions = {}): DriverFactory {
  const packageSpec = assertPinned(options.packageSpec ?? DEFAULT_WEB_DRIVER);
  const log = options.log ?? (() => {});

  return async (launch): Promise<DriverSession> => {
    const started = Date.now();
    const transport = new StdioClientTransport({
      command: npxCommand(),
      args: playwrightArgs(packageSpec, launch),
      // Anything the driver writes relative to its cwd stays inside the lease folder.
      cwd: launch.outputDir,
      env: Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string')),
      stderr: 'pipe',
    });
    let stderrTail = '';
    transport.stderr?.on('data', (d: Buffer) => {
      stderrTail = (stderrTail + d.toString()).slice(-4000);
    });
    const client = new Client({ name: 'paritest-qa-core', version: '0.1.0' });
    try {
      await client.connect(transport);
    } catch (err) {
      if (transport.pid) killTree(transport.pid);
      throw new Error(`${err instanceof Error ? err.message : String(err)}${stderrTail ? `\n${stderrTail.trim()}` : ''}`);
    }
    log(`lease ${launch.leaseId}: ${packageSpec} (${launch.platform}) ready in ${Date.now() - started} ms, pid ${transport.pid ?? '?'}`);

    return {
      listTools: async () => (await client.listTools()).tools,
      callTool: async (name, args, timeoutMs) =>
        (await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs })) as CallToolResult,
      close: async () => {
        const pid = transport.pid;
        await Promise.race([client.close().catch(() => {}), new Promise((r) => setTimeout(r, CLOSE_TIMEOUT_MS).unref())]);
        // npx.cmd leaves cmd.exe and the browser behind on Windows unless the whole tree is killed.
        if (pid) killTree(pid);
      },
    };
  };
}
