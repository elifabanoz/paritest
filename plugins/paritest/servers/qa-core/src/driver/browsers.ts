// Playwright-managed browsers (chromium, webkit, firefox) at the revisions the pinned driver needs.
// System browsers (chrome, msedge) are not downloaded by paritest; doctor reports them instead.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pins from '../../../../drivers.json' with { type: 'json' };
import { withFileLock } from './install.js';

export type ManagedBrowser = 'chromium' | 'webkit' | 'firefox';
export const MANAGED_BROWSERS: readonly ManagedBrowser[] = ['chromium', 'webkit', 'firefox'];

export const PINNED_WEB_DRIVER: string = pins.web.package;
export const PINNED_MOBILE_DRIVER: string = pins.mobile.package;
export const PINNED_REPLAY_WEB: string = pins.replay.web;
const REVISIONS: Record<string, string> = pins.web.browsers;

/**
 * Folders a browser needs. Playwright MCP's `--browser chromium` runs full Chromium even headless
 * (verified: with only the headless shell it fails with "chrome-for-testing is not installed"), and
 * replays use `channel: 'chromium'`, so the separate headless shell is never needed.
 */
const REQUIRED: Record<ManagedBrowser, string[]> = {
  chromium: ['chromium'],
  webkit: ['webkit'],
  firefox: ['firefox'],
};

export function isManagedBrowser(b: string): b is ManagedBrowser {
  return (MANAGED_BROWSERS as readonly string[]).includes(b);
}

/** Where Playwright keeps browsers (PLAYWRIGHT_BROWSERS_PATH or the per-OS cache). */
export function browsersPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string | undefined {
  const override = env.PLAYWRIGHT_BROWSERS_PATH;
  if (override === '0') return undefined; // browsers live inside the package; cannot check from outside
  if (override) return path.resolve(override);
  if (platform === 'win32') return path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'ms-playwright');
  if (platform === 'darwin') return path.join(home, 'Library', 'Caches', 'ms-playwright');
  return path.join(env.XDG_CACHE_HOME ?? path.join(home, '.cache'), 'ms-playwright');
}

/** Folder names Playwright uses, e.g. chromium-headless-shell@1255 → chromium_headless_shell-1255. */
export function requiredFolders(browser: ManagedBrowser, revisions: Record<string, string> = REVISIONS): string[] {
  return REQUIRED[browser].map((name) => {
    const rev = revisions[name];
    if (!rev) throw new Error(`no pinned revision for ${name} in drivers.json`);
    return `${name.replace(/-/g, '_')}-${rev}`;
  });
}

/** Missing folders for a browser; a folder counts only once Playwright marked it INSTALLATION_COMPLETE. */
export function missingBrowserFolders(browser: ManagedBrowser, root: string | undefined = browsersPath()): string[] {
  if (!root) return [];
  return requiredFolders(browser).filter((f) => !existsSync(path.join(root, f, 'INSTALLATION_COMPLETE')));
}

/** `install-browser` arguments; Chromium without the headless shell (~290 MB less, ~28 s on the M6 line). */
export function installBrowserArgs(browser: ManagedBrowser): string[] {
  return browser === 'chromium' ? ['install-browser', browser, '--no-shell'] : ['install-browser', browser];
}

export function installBrowserCommand(browser: ManagedBrowser, spec: string = PINNED_WEB_DRIVER): string {
  return `npx -y ${spec} ${installBrowserArgs(browser).join(' ')}`;
}

export interface EnsureBrowserOptions {
  /** Entry point of the installed driver; without it the npx fallback is used. */
  binPath?: string | undefined;
  spec?: string;
  lockRoot: string;
  log?: (message: string) => void;
  /** For tests. */
  run?: (command: string, args: string[]) => Promise<void>;
  /** Waits before each retry of a failed download; downloads time out now and then (M6 acceptance run). */
  retryDelaysMs?: number[];
  /** For tests. */
  sleep?: (ms: number) => Promise<void>;
}

export const BROWSER_RETRY_DELAYS_MS = [5_000, 15_000];

const runProcess = (command: string, args: string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    const shell = process.platform === 'win32' && command.endsWith('.cmd');
    const child = shell
      ? spawn([command, ...args].join(' '), { shell: true, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
      : spawn(command, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} exited with ${code}: ${stderr.trim()}`))));
  });

/** Downloads a Playwright-managed browser with the pinned driver's own installer, once. */
export async function ensureBrowser(browser: ManagedBrowser, options: EnsureBrowserOptions): Promise<'present' | 'installed'> {
  if (missingBrowserFolders(browser).length === 0) return 'present';
  const log = options.log ?? (() => {});
  const run = options.run ?? runProcess;
  const spec = options.spec ?? PINNED_WEB_DRIVER;
  return withFileLock(path.join(options.lockRoot, `browser-${browser}.lock`), async () => {
    if (missingBrowserFolders(browser).length === 0) return 'present';
    const started = Date.now();
    const delays = options.retryDelaysMs ?? BROWSER_RETRY_DELAYS_MS;
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    log(`downloading ${browser} for ${spec} (first use)`);
    for (let attempt = 0; ; attempt++) {
      try {
        if (options.binPath) await run(process.execPath, [options.binPath, ...installBrowserArgs(browser)]);
        else await run(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['-y', spec, ...installBrowserArgs(browser)]);
        break;
      } catch (err) {
        const delay = delays[attempt];
        if (delay === undefined) throw err;
        log(`downloading ${browser} failed (${err instanceof Error ? err.message.split('\n')[0] : String(err)}); retrying in ${delay / 1000} s`);
        await sleep(delay);
      }
    }
    const still = missingBrowserFolders(browser);
    if (still.length) throw new Error(`${browser} install finished but ${still.join(', ')} is still missing`);
    log(`${browser} ready in ${Date.now() - started} ms`);
    return 'installed';
  });
}
