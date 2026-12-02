// Starts one @playwright/mcp child per web lease (ARCHITECTURE §5.0).
// Preferred: the pinned package installed once under ${CLAUDE_PLUGIN_DATA}/drivers, started with
// `node <bin>`. Fallback (no plugin data folder, or the install failed): npx.
import os from 'node:os';
import path from 'node:path';
import { ensureBrowser, installBrowserCommand, isManagedBrowser, PINNED_WEB_DRIVER } from './browsers.js';
import type { DriverFactory, DriverLaunch, LeaseInfo } from './gateway.js';
import { DriverInstaller } from './install.js';
import { resolveWebBrowser, webProfile, type WebBrowser } from './profiles.js';
import { assertPinned, nodeLauncher, npxCommand, npxLauncher, resolveInstalledBin, startDriverSession } from './session.js';

export { assertPinned, isAlive, killTree, nodeLauncher, npxCommand, npxLauncher, type Launcher } from './session.js';

export const DEFAULT_WEB_DRIVER = PINNED_WEB_DRIVER;

/** Playwright MCP flags for one lease (without the launcher part). */
export function playwrightFlags(launch: Pick<DriverLaunch, 'platform' | 'outputDir'>, browser: WebBrowser = resolveWebBrowser(launch.platform).browser): string[] {
  const profile = webProfile(launch.platform);
  const flags = [
    '--isolated',
    '--headless',
    '--browser', browser,
    '--output-dir', launch.outputDir,
    // Action tools would otherwise write a snapshot file after every call; runners snapshot explicitly.
    '--snapshot-mode', 'none',
    // browser_generate_locator, browser_verify_* help runners resolve testIds and check expectations.
    '--caps', 'testing',
  ];
  if (profile.device) flags.push('--device', profile.device);
  return flags;
}

/** With `filename`, Playwright MCP saves to its cwd and returns no image, so the gateway could not keep the evidence. */
export function pinPlaywrightArgs(_lease: LeaseInfo, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if ((tool === 'browser_take_screenshot' || tool === 'browser_snapshot') && 'filename' in args) {
    const { filename: _f, ...rest } = args;
    return rest;
  }
  return args;
}

export interface PlaywrightFactoryOptions {
  packageSpec?: string;
  /** ${CLAUDE_PLUGIN_DATA}; drivers are installed under <dataDir>/drivers. Without it npx is used. */
  dataDir?: string | undefined;
  installer?: DriverInstaller;
  log?: (message: string) => void;
  /** For tests: Chrome's path, or null for "not installed". Default: looked up like Playwright does. */
  chromePath?: string | null;
  /** For tests: replaces the browser download and the driver start. */
  ensureBrowserFn?: typeof ensureBrowser;
}

export function createPlaywrightFactory(options: PlaywrightFactoryOptions = {}): DriverFactory {
  const packageSpec = assertPinned(options.packageSpec ?? DEFAULT_WEB_DRIVER);
  const log = options.log ?? (() => {});
  const installer = options.installer ?? (options.dataDir ? new DriverInstaller({ dataDir: options.dataDir, log }) : undefined);
  const lockRoot = path.join(options.dataDir ?? os.tmpdir(), options.dataDir ? 'locks' : 'paritest-locks');
  if (!installer) log(`no plugin data folder; ${packageSpec} will be started through ${npxCommand()} (slower start)`);

  return async (launch) => {
    const binPath = await resolveInstalledBin(installer, packageSpec, log);
    const resolved = options.chromePath === undefined ? resolveWebBrowser(launch.platform) : resolveWebBrowser(launch.platform, options.chromePath);
    if (resolved.fellBack) log(`lease ${launch.leaseId}: ${launch.platform} prefers Google Chrome, which is not installed; using Playwright ${resolved.browser} instead`);
    const browser = resolved.browser;
    const flags = playwrightFlags(launch, browser);
    const launcher = binPath ? nodeLauncher(binPath, flags) : npxLauncher(packageSpec, flags);

    if (isManagedBrowser(browser)) {
      try {
        await (options.ensureBrowserFn ?? ensureBrowser)(browser, { binPath, spec: packageSpec, lockRoot, log });
      } catch (err) {
        throw new Error(`${browser} is not installed and could not be downloaded (${err instanceof Error ? err.message : String(err)}). Install it with: ${installBrowserCommand(browser, packageSpec)}`);
      }
    }
    return startDriverSession({ launcher, launch, label: packageSpec, log });
  };
}
