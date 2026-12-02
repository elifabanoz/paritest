import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import pins from '../../../drivers.json' with { type: 'json' };
import { installBrowserCommand, requiredFolders } from '../src/driver/browsers.js';
import { installDirFor, parseSpec } from '../src/driver/install.js';
import { BLOCKED_MOBILE_TOOLS } from '../src/driver/mobile.js';
import { playwrightFlags } from '../src/driver/playwright.js';
import { tempDir } from './helpers.js';

const pluginRoot = path.join(import.meta.dirname, '..', '..', '..');
const doctor = path.join(pluginRoot, 'scripts', 'doctor.mjs');

interface DoctorModule {
  listDriverTools(launch: { command: string; args: string[]; env?: Record<string, string>; timeoutMs?: number }): Promise<string[]>;
  toolsCheck(name: string, spec: string, required: string[], found: string[]): { level: string; detail: string };
}
const loadDoctor = async (): Promise<DoctorModule> => (await import(pathToFileURL(doctor).href)) as DoctorModule;

/** A stdio MCP stand-in that serves its tools in pages of two. */
const FAKE_DRIVER = `
const tools = ['browser_navigate', 'browser_click', 'browser_snapshot'];
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (msg.id === undefined) continue;
    let result;
    if (msg.method === 'initialize') result = { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '0' } };
    else {
      const start = Number(msg.params.cursor ?? 0);
      result = { tools: tools.slice(start, start + 2).map((name) => ({ name, inputSchema: { type: 'object' } })), ...(start + 2 < tools.length ? { nextCursor: String(start + 2) } : {}) };
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
  }
});
`;
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

function run(env: Record<string, string>, args: string[] = []) {
  const r = spawnSync(process.execPath, [doctor, ...args], { env: { ...process.env, CLAUDE_PLUGIN_DATA: '', PARITEST_PLUGIN_DATA: '', ...env }, encoding: 'utf8' });
  return { out: r.stdout, code: r.status };
}

describe('doctor', () => {
  it('finds the driver where qa-core installs it and reports missing browsers with the pinned command', async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const dataDir = path.join(t.dir, 'data');
    const { name, version } = parseSpec(pins.web.package);
    const pkgDir = path.join(installDirFor(dataDir, pins.web.package), 'node_modules', ...name.split('/'));
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version }));

    const browsers = path.join(t.dir, 'browsers');
    // WebKit present, Chromium missing.
    for (const f of requiredFolders('webkit')) {
      mkdirSync(path.join(browsers, f), { recursive: true });
      writeFileSync(path.join(browsers, f, 'INSTALLATION_COMPLETE'), '');
    }
    const { out } = run({ CLAUDE_PLUGIN_DATA: dataDir, PLAYWRIGHT_BROWSERS_PATH: browsers });
    expect(out).toContain(`OK   Web driver: ${pins.web.package} installed`);
    expect(out).toMatch(/OK {3}Playwright webkit: r\d+ \(web:iphone-webkit\)/);

    // Chromium matters only without Chrome (the Pixel profile prefers installed Chrome).
    const d = (await import(pathToFileURL(doctor).href)) as {
      playwrightBrowserChecks(root: string, chrome: string | undefined): { name: string; level: string; detail: string; fix?: string }[];
      chromeCheck(chrome: string | undefined): { level: string; detail: string };
    };
    const noChrome = d.playwrightBrowserChecks(browsers, undefined).find((c) => c.name === 'Playwright chromium')!;
    expect(noChrome).toMatchObject({ level: 'warn', fix: installBrowserCommand('chromium') });
    expect(noChrome.detail).toBe(`missing ${requiredFolders('chromium').join(', ')}; needed for web:pixel-chrome because Google Chrome is not installed, downloaded automatically on its first run`);
    const withChrome = d.playwrightBrowserChecks(browsers, 'C:\\Chrome\\chrome.exe').find((c) => c.name === 'Playwright chromium')!;
    expect(withChrome).toEqual({ name: 'Playwright chromium', level: 'ok', detail: 'not needed: web:pixel-chrome runs on Google Chrome' });
    expect(d.chromeCheck('C:\\Chrome\\chrome.exe')).toMatchObject({ level: 'ok', detail: 'C:\\Chrome\\chrome.exe (used by web:desktop-chrome and web:pixel-chrome)' });
    expect(d.chromeCheck(undefined).detail).toContain('web:pixel-chrome falls back to Playwright Chromium');
  });

  it('is silent in quiet mode unless something blocks', () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const { out, code } = run({ PLAYWRIGHT_BROWSERS_PATH: path.join(t.dir, 'none') }, ['--quiet']);
    expect(code).toBe(0);
    expect(out).not.toMatch(/Playwright/);
  });
});

describe('doctor --tools', () => {
  it('lists every page of a driver tool list over stdio', async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const script = path.join(t.dir, 'fake-driver.mjs');
    writeFileSync(script, FAKE_DRIVER);
    const { listDriverTools } = await loadDoctor();
    expect(await listDriverTools({ command: process.execPath, args: [script] })).toEqual(['browser_navigate', 'browser_click', 'browser_snapshot']);
  });

  it('reports a driver that exits before answering, with its stderr', async () => {
    const { listDriverTools } = await loadDoctor();
    await expect(listDriverTools({ command: process.execPath, args: ['-e', 'console.error("no browser here"); process.exit(3)'] })).rejects.toThrow(/exited with code 3.*no browser here/);
  });

  it('fails when a pinned driver lacks a tool paritest uses', async () => {
    const { toolsCheck } = await loadDoctor();
    expect(toolsCheck('Web driver tools', 'x@1.0.0', ['browser_click', 'browser_wait_for'], ['browser_click']).level).toBe('fail');
    expect(toolsCheck('Web driver tools', 'x@1.0.0', ['browser_click', 'browser_wait_for'], ['browser_click']).detail).toContain('lacks browser_wait_for');
    expect(toolsCheck('Web driver tools', 'x@1.0.0', ['browser_click'], ['browser_click', 'browser_tabs']).level).toBe('ok');
  });

  it('knows every driver tool that agents, skills and workflows mention', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(md|js)$/.test(e.name)) files.push(p);
      }
    };
    for (const d of ['agents', 'skills', 'workflows']) walk(path.join(pluginRoot, d));
    const mentioned = new Set(files.flatMap((f) => readFileSync(f, 'utf8').match(/\b(?:browser|mobile)_[a-z_]*[a-z]\b/g) ?? []));
    const known = new Set([...pins.web.tools, ...pins.mobile.tools]);
    const unknown = [...mentioned].filter((t) => !known.has(t) && !BLOCKED_MOBILE_TOOLS.has(t));
    expect(mentioned.size).toBeGreaterThan(10);
    expect(unknown).toEqual([]);
  });

  it('starts the web driver with the same capability flags as qa-core', () => {
    const flags = playwrightFlags({ platform: 'web', outputDir: 'out' });
    expect(flags[flags.indexOf('--caps') + 1]).toBe('testing');
    expect(readFileSync(doctor, 'utf8')).toContain(`'--caps', 'testing'`);
  });
});
