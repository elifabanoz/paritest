// Starts one @playwright/mcp child per lease (ARCHITECTURE §5.0) and speaks MCP to it.
// Preferred: the pinned package installed once under ${CLAUDE_PLUGIN_DATA}/drivers, started with
// `node <bin>`. Fallback (no plugin data folder, or the install failed): npx.
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ensureBrowser, installBrowserCommand, isManagedBrowser, PINNED_WEB_DRIVER } from './browsers.js';
import type { DriverFactory, DriverLaunch, DriverSession, LeaseInfo } from './gateway.js';
import { DriverInstaller } from './install.js';
import { webProfile } from './profiles.js';

export const DEFAULT_WEB_DRIVER = PINNED_WEB_DRIVER;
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

/** Playwright MCP flags for one lease (without the launcher part). */
export function playwrightFlags(launch: Pick<DriverLaunch, 'platform' | 'outputDir'>): string[] {
  const profile = webProfile(launch.platform);
  const flags = [
    '--isolated',
    '--headless',
    '--browser', profile.browser,
    '--output-dir', launch.outputDir,
    // Action tools would otherwise write a snapshot file after every call; runners snapshot explicitly.
    '--snapshot-mode', 'none',
    // browser_generate_locator, browser_verify_* help runners resolve testIds and check expectations.
    '--caps', 'testing',
  ];
  if (profile.device) flags.push('--device', profile.device);
  return flags;
}

export interface Launcher {
  mode: 'node' | 'npx';
  command: string;
  args: string[];
  binPath?: string;
}

export function nodeLauncher(binPath: string, flags: string[]): Launcher {
  return { mode: 'node', command: process.execPath, args: [binPath, ...flags], binPath };
}

export function npxLauncher(spec: string, flags: string[], platform: NodeJS.Platform = process.platform): Launcher {
  return { mode: 'npx', command: npxCommand(platform), args: ['-y', assertPinned(spec), ...flags] };
}

/** With `filename`, Playwright MCP saves to its cwd and returns no image, so the gateway could not keep the evidence. */
export function pinPlaywrightArgs(_lease: LeaseInfo, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if ((tool === 'browser_take_screenshot' || tool === 'browser_snapshot') && 'filename' in args) {
    const { filename: _f, ...rest } = args;
    return rest;
  }
  return args;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Kills a process and all its descendants. Only call it for a pid that is known to be alive. */
export function killTree(pid: number): void {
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
  /** ${CLAUDE_PLUGIN_DATA}; drivers are installed under <dataDir>/drivers. Without it npx is used. */
  dataDir?: string | undefined;
  installer?: DriverInstaller;
  log?: (message: string) => void;
}

export function createPlaywrightFactory(options: PlaywrightFactoryOptions = {}): DriverFactory {
  const packageSpec = assertPinned(options.packageSpec ?? DEFAULT_WEB_DRIVER);
  const log = options.log ?? (() => {});
  const installer = options.installer ?? (options.dataDir ? new DriverInstaller({ dataDir: options.dataDir, log }) : undefined);
  const lockRoot = path.join(options.dataDir ?? os.tmpdir(), options.dataDir ? 'locks' : 'paritest-locks');
  if (!installer) log(`no plugin data folder; ${packageSpec} will be started through ${npxCommand()} (slower start)`);

  const resolveBin = async (): Promise<string | undefined> => {
    if (!installer) return undefined;
    try {
      return (await installer.ensure(packageSpec)).binPath;
    } catch (err) {
      log(`could not install ${packageSpec} (${err instanceof Error ? err.message.split('\n')[0] : String(err)}); falling back to ${npxCommand()}`);
      return undefined;
    }
  };

  return async (launch): Promise<DriverSession> => {
    const started = Date.now();
    const binPath = await resolveBin();
    const flags = playwrightFlags(launch);
    const launcher = binPath ? nodeLauncher(binPath, flags) : npxLauncher(packageSpec, flags);

    const browser = webProfile(launch.platform).browser;
    if (isManagedBrowser(browser)) {
      try {
        await ensureBrowser(browser, { binPath, spec: packageSpec, lockRoot, log });
      } catch (err) {
        throw new Error(`${browser} is not installed and could not be downloaded (${err instanceof Error ? err.message : String(err)}). Install it with: ${installBrowserCommand(browser, packageSpec)}`);
      }
    }

    const transport = new StdioClientTransport({
      command: launcher.command,
      args: launcher.args,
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
      if (transport.pid && isAlive(transport.pid)) killTree(transport.pid);
      throw new Error(`${err instanceof Error ? err.message : String(err)}${stderrTail ? `\n${stderrTail.trim()}` : ''}`);
    }
    const pid = transport.pid ?? undefined;
    log(`lease ${launch.leaseId}: ${packageSpec} via ${launcher.mode} (${launch.platform}) ready in ${Date.now() - started} ms, pid ${pid ?? '?'}`);

    return {
      ...(pid !== undefined ? { pid } : {}),
      launcher: launcher.mode,
      listTools: async () => (await client.listTools()).tools,
      callTool: async (name, args, timeoutMs) =>
        (await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs })) as CallToolResult,
      close: async () => {
        // npx.cmd: stdin EOF does not end cmd.exe and the tree is orphaned once the parent exits,
        // so kill the whole tree first while the parent pid is still valid.
        if (launcher.mode === 'npx' && pid !== undefined && isAlive(pid)) killTree(pid);
        await Promise.race([client.close().catch(() => {}), new Promise((r) => setTimeout(r, CLOSE_TIMEOUT_MS).unref())]);
        // node: Playwright MCP closes its browser on stdin EOF. Kill the tree only if it is still
        // alive; a dead pid may already belong to an unrelated process.
        if (pid !== undefined && isAlive(pid)) killTree(pid);
      },
    };
  };
}
