// Starts one driver MCP child process and wraps it as a DriverSession. Shared by every driver
// (Playwright MCP for web, mobile-mcp for Android/iOS), so all of them get the same launcher
// choice (installed bin with node, npx fallback) and the same safe shutdown.
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { DriverLaunch, DriverSession } from './gateway.js';
import type { DriverInstaller } from './install.js';

const CLOSE_TIMEOUT_MS = 3000;

/** npx is a .cmd shim on Windows (the SDK spawns it through cross-spawn). */
export const npxCommand = (platform: NodeJS.Platform = process.platform): string => (platform === 'win32' ? 'npx.cmd' : 'npx');

/** Driver packages must be pinned to an exact version; a moving tag would change tool names under the runners. */
export function assertPinned(spec: string): string {
  if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(spec)) {
    throw new Error(`driver package "${spec}" must be pinned to an exact version`);
  }
  return spec;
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

/** The installed bin of a pinned package, or undefined (with a log line) to fall back to npx. */
export async function resolveInstalledBin(installer: DriverInstaller | undefined, spec: string, log: (m: string) => void): Promise<string | undefined> {
  if (!installer) return undefined;
  try {
    return (await installer.ensure(spec)).binPath;
  } catch (err) {
    log(`could not install ${spec} (${err instanceof Error ? err.message.split('\n')[0] : String(err)}); falling back to ${npxCommand()}`);
    return undefined;
  }
}

export interface StartOptions {
  launcher: Launcher;
  launch: DriverLaunch;
  /** Extra environment for the driver process. */
  env?: Record<string, string>;
  label: string;
  log: (message: string) => void;
}

export async function startDriverSession({ launcher, launch, env, label, log }: StartOptions): Promise<DriverSession> {
  const started = Date.now();
  const transport = new StdioClientTransport({
    command: launcher.command,
    args: launcher.args,
    // Anything the driver writes relative to its cwd stays inside the lease folder.
    cwd: launch.outputDir,
    env: { ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string')), ...env },
    stderr: 'pipe',
  });
  let stderrTail = '';
  transport.stderr?.on('data', (d: Buffer) => {
    stderrTail = (stderrTail + d.toString()).slice(-4000);
  });
  const client = new Client({ name: 'paritest-qa-core', version: '0.4.1' });
  try {
    await client.connect(transport);
  } catch (err) {
    if (transport.pid && isAlive(transport.pid)) killTree(transport.pid);
    throw new Error(`${err instanceof Error ? err.message : String(err)}${stderrTail ? `\n${stderrTail.trim()}` : ''}`);
  }
  const pid = transport.pid ?? undefined;
  log(`lease ${launch.leaseId}: ${label} via ${launcher.mode} (${launch.platform}) ready in ${Date.now() - started} ms, pid ${pid ?? '?'}`);

  return {
    ...(pid !== undefined ? { pid } : {}),
    launcher: launcher.mode,
    listTools: async () => (await client.listTools()).tools,
    callTool: async (name, args, timeoutMs) => (await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs })) as CallToolResult,
    close: async () => {
      // npx.cmd: stdin EOF does not end cmd.exe and the tree is orphaned once the parent exits,
      // so kill the whole tree first while the parent pid is still valid.
      if (launcher.mode === 'npx' && pid !== undefined && isAlive(pid)) killTree(pid);
      await Promise.race([client.close().catch(() => {}), new Promise((r) => setTimeout(r, CLOSE_TIMEOUT_MS).unref())]);
      // node: the driver exits on stdin EOF. Kill the tree only if it is still alive; a dead pid may
      // already belong to an unrelated process.
      if (pid !== undefined && isAlive(pid)) killTree(pid);
    },
  };
}
