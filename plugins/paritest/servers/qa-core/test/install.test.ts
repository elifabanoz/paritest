import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import mcpJson from '../../../.mcp.json' with { type: 'json' };
import pins from '../../../drivers.json' with { type: 'json' };
import { browsersPath, installBrowserCommand, missingBrowserFolders, requiredFolders } from '../src/driver/browsers.js';
import { DriverInstaller, installDirFor, npmInstallArgs, parseSpec, readInstalled, resolveBin, withFileLock, type NpmRunner } from '../src/driver/install.js';
import { tempDir } from './helpers.js';

const SPEC = '@playwright/mcp@0.0.86';
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));
function tmp() {
  const t = tempDir();
  cleanups.push(t.cleanup);
  return t.dir;
}

/** A fake `npm install` that lays down a package folder like npm would. */
function fakeNpm(opts: { version?: string; delayMs?: number; fail?: boolean } = {}): { npm: NpmRunner; calls: string[][] } {
  const calls: string[][] = [];
  const npm: NpmRunner = async (args, cwd) => {
    calls.push(args);
    await new Promise((r) => setTimeout(r, opts.delayMs ?? 5));
    if (opts.fail) throw new Error('npm ERR! network request failed');
    const { name, version } = parseSpec(args[1]!);
    const dir = path.join(cwd, 'node_modules', ...name.split('/'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: opts.version ?? version, bin: { 'playwright-mcp': 'cli.js' } }));
    writeFileSync(path.join(dir, 'cli.js'), '');
  };
  return { npm, calls };
}

describe('pins', () => {
  it('keeps .mcp.json and drivers.json in sync', () => {
    const env = mcpJson.mcpServers['qa-core'].env;
    expect(env.PARITEST_WEB_DRIVER).toBe(pins.web.package);
    expect(env.PARITEST_MOBILE_DRIVER).toBe(pins.mobile.package);
    expect(env.PARITEST_PLUGIN_DATA).toBe('${CLAUDE_PLUGIN_DATA}');
  });
});

describe('package spec and bin resolution', () => {
  it('parses exact pins only', () => {
    expect(parseSpec(SPEC)).toEqual({ name: '@playwright/mcp', version: '0.0.86' });
    expect(parseSpec('left-pad@1.3.0')).toEqual({ name: 'left-pad', version: '1.3.0' });
    expect(() => parseSpec('@playwright/mcp@latest')).toThrow(/not an exactly pinned/);
    expect(() => parseSpec('@playwright/mcp@0.0.86 && calc')).toThrow(/not an exactly pinned/);
    expect(npmInstallArgs(SPEC)).toEqual(['install', SPEC, '--save-exact', '--no-audit', '--no-fund', '--no-update-notifier', '--loglevel=error']);
  });

  it('reads the entry point from package.json "bin"', () => {
    expect(resolveBin({ name: '@playwright/mcp', bin: { 'playwright-mcp': 'cli.js' } })).toBe('cli.js');
    expect(resolveBin({ name: 'tool', bin: 'bin/tool.js' })).toBe('bin/tool.js');
    expect(resolveBin({ name: '@x/tool', bin: { other: 'a.js', tool: 'b.js' } })).toBe('b.js');
    expect(() => resolveBin({ name: 'x', bin: { a: '1', b: '2' } })).toThrow(/several bin entries/);
    expect(() => resolveBin({ name: 'x' })).toThrow(/no "bin"/);
  });

  it('installs each pin in its own folder', () => {
    expect(installDirFor('/data', SPEC)).toBe(path.join('/data', 'drivers', 'playwright__mcp@0.0.86'));
  });
});

describe('DriverInstaller', () => {
  it('installs lazily once and reuses the installation', async () => {
    const dataDir = tmp();
    const { npm, calls } = fakeNpm();
    const installer = new DriverInstaller({ dataDir, npm });
    expect(readInstalled(installDirFor(dataDir, SPEC), SPEC)).toBeUndefined();
    const a = await installer.ensure(SPEC);
    expect(a.binPath).toBe(path.join(installDirFor(dataDir, SPEC), 'node_modules', '@playwright', 'mcp', 'cli.js'));
    await installer.ensure(SPEC);
    await new DriverInstaller({ dataDir, npm }).ensure(SPEC); // a new process finds it installed
    expect(calls).toHaveLength(1);
  });

  it('runs a single installation for concurrent leases', async () => {
    const dataDir = tmp();
    const { npm, calls } = fakeNpm({ delayMs: 100 });
    const installer = new DriverInstaller({ dataDir, npm });
    const results = await Promise.all([installer.ensure(SPEC), installer.ensure(SPEC), installer.ensure(SPEC)]);
    expect(calls).toHaveLength(1);
    expect(new Set(results.map((r) => r.binPath)).size).toBe(1);
  });

  it('serializes two installer instances (two processes) with the file lock', async () => {
    const dataDir = tmp();
    const shared = fakeNpm({ delayMs: 150 });
    const [a, b] = await Promise.all([
      new DriverInstaller({ dataDir, npm: shared.npm, lock: { pollMs: 20 } }).ensure(SPEC),
      new DriverInstaller({ dataDir, npm: shared.npm, lock: { pollMs: 20 } }).ensure(SPEC),
    ]);
    expect(shared.calls).toHaveLength(1);
    expect(a.binPath).toBe(b.binPath);
  });

  it('reinstalls when the installed version does not match the pin', async () => {
    const dataDir = tmp();
    const wrong = fakeNpm({ version: '0.0.85' });
    await expect(new DriverInstaller({ dataDir, npm: wrong.npm }).ensure(SPEC)).rejects.toThrow(/not installed correctly/);
    // Simulate a stale install from an older pin sitting in the folder.
    const dir = installDirFor(dataDir, SPEC);
    const pkgDir = path.join(dir, 'node_modules', '@playwright', 'mcp');
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@playwright/mcp', version: '0.0.85', bin: { 'playwright-mcp': 'cli.js' } }));
    writeFileSync(path.join(pkgDir, 'cli.js'), '');
    expect(readInstalled(dir, SPEC)).toBeUndefined();
    const good = fakeNpm();
    const r = await new DriverInstaller({ dataDir, npm: good.npm }).ensure(SPEC);
    expect(good.calls).toHaveLength(1);
    expect(JSON.parse(readFileSync(path.join(r.packageDir, 'package.json'), 'utf8')).version).toBe('0.0.86');
  });

  it('fails cleanly without leaving a half-installed folder', async () => {
    const dataDir = tmp();
    const { npm } = fakeNpm({ fail: true });
    await expect(new DriverInstaller({ dataDir, npm }).ensure(SPEC)).rejects.toThrow(/network request failed/);
    expect(existsSync(installDirFor(dataDir, SPEC))).toBe(false);
    expect(existsSync(`${installDirFor(dataDir, SPEC)}.staging`)).toBe(false);
    expect(existsSync(`${installDirFor(dataDir, SPEC)}.lock`)).toBe(false);
  });
});

describe('withFileLock', () => {
  it('takes over a stale lock left by a dead process', async () => {
    const lock = path.join(tmp(), 'x.lock');
    mkdirSync(lock);
    const old = new Date(Date.now() - 60 * 60_000);
    utimesSync(lock, old, old);
    await expect(withFileLock(lock, async () => 'ran', { staleMs: 1000 })).resolves.toBe('ran');
    expect(existsSync(lock)).toBe(false);
  });

  it('times out on a fresh lock held by someone else', async () => {
    const lock = path.join(tmp(), 'y.lock');
    mkdirSync(lock);
    await expect(withFileLock(lock, async () => 'ran', { timeoutMs: 100, pollMs: 20 })).rejects.toThrow(/timed out/);
  });
});

describe('browsers', () => {
  it('maps pinned revisions to Playwright folder names', () => {
    // Full Chromium only: Playwright MCP runs it headless, so the separate headless shell is never needed.
    expect(requiredFolders('chromium')).toEqual([`chromium-${pins.web.browsers.chromium}`]);
    expect(installBrowserCommand('chromium')).toBe(`npx -y ${pins.web.package} install-browser chromium --no-shell`);
    expect(requiredFolders('webkit')).toEqual([`webkit-${pins.web.browsers.webkit}`]);
  });

  it('finds the per-OS browser cache and honours PLAYWRIGHT_BROWSERS_PATH', () => {
    expect(browsersPath({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u')).toBe(path.join('C:\\Users\\u\\AppData\\Local', 'ms-playwright'));
    expect(browsersPath({}, 'darwin', '/Users/u')).toBe(path.join('/Users/u', 'Library', 'Caches', 'ms-playwright'));
    expect(browsersPath({}, 'linux', '/home/u')).toBe(path.join('/home/u', '.cache', 'ms-playwright'));
    expect(browsersPath({ PLAYWRIGHT_BROWSERS_PATH: '0' }, 'linux', '/home/u')).toBeUndefined();
  });

  it('counts a browser as installed only when Playwright marked it complete', () => {
    const root = tmp();
    expect(missingBrowserFolders('webkit', root)).toEqual([`webkit-${pins.web.browsers.webkit}`]);
    mkdirSync(path.join(root, `webkit-${pins.web.browsers.webkit}`));
    expect(missingBrowserFolders('webkit', root)).toHaveLength(1); // folder without marker = partial download
    writeFileSync(path.join(root, `webkit-${pins.web.browsers.webkit}`, 'INSTALLATION_COMPLETE'), '');
    expect(missingBrowserFolders('webkit', root)).toEqual([]);
    expect(installBrowserCommand('webkit')).toBe(`npx -y ${pins.web.package} install-browser webkit`);
  });
});
