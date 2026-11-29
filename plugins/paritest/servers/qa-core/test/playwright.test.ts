import { execFileSync } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DriverGateway, type DriverSession, type LeaseInfo } from '../src/driver/gateway.js';
import { DriverInstaller } from '../src/driver/install.js';
import {
  assertPinned, createPlaywrightFactory, isAlive, nodeLauncher, npxCommand, npxLauncher, pinPlaywrightArgs, playwrightFlags,
} from '../src/driver/playwright.js';
import { saveSpec } from '../src/spec/store.js';
import { createRun } from '../src/tools/run.js';
import { fixture, testContext } from './helpers.js';

describe('playwright driver launch', () => {
  it('requires an exactly pinned package', () => {
    expect(assertPinned('@playwright/mcp@0.0.86')).toBe('@playwright/mcp@0.0.86');
    expect(assertPinned('@playwright/mcp@1.2.3-alpha.1')).toBe('@playwright/mcp@1.2.3-alpha.1');
    expect(() => assertPinned('@playwright/mcp@latest')).toThrow(/must be pinned/);
    expect(() => assertPinned('@playwright/mcp@^0.0.86')).toThrow(/must be pinned/);
    expect(() => assertPinned('@playwright/mcp')).toThrow(/must be pinned/);
  });

  it('builds isolated headless flags per profile', () => {
    const out = path.resolve('/runs/r/driver/ls_1');
    expect(playwrightFlags({ platform: 'web', outputDir: out })).toEqual([
      '--isolated', '--headless', '--browser', 'chrome', '--output-dir', out, '--snapshot-mode', 'none', '--caps', 'testing',
    ]);
    expect(playwrightFlags({ platform: 'web:iphone-webkit', outputDir: out })).toEqual(expect.arrayContaining(['--browser', 'webkit', '--device', 'iPhone 15']));
  });

  it('starts the installed bin with node, or falls back to npx', () => {
    expect(nodeLauncher('/d/cli.js', ['--headless'])).toEqual({ mode: 'node', command: process.execPath, args: ['/d/cli.js', '--headless'], binPath: '/d/cli.js' });
    expect(npxLauncher('@playwright/mcp@0.0.86', ['--headless'], 'win32')).toEqual({ mode: 'npx', command: 'npx.cmd', args: ['-y', '@playwright/mcp@0.0.86', '--headless'] });
    expect(npxCommand('linux')).toBe('npx');
  });

  it('falls back to npx and logs it when the install fails', async () => {
    const logs: string[] = [];
    const installer = new DriverInstaller({ dataDir: os.tmpdir(), npm: async () => { throw new Error('getaddrinfo ENOTFOUND registry.npmjs.org'); } });
    // Point the browser check at a profile that needs no download (system Chrome) and stop before spawning.
    const factory = createPlaywrightFactory({ installer, dataDir: path.join(os.tmpdir(), 'paritest-fallback-test'), log: (m) => logs.push(m) });
    const launch = { leaseId: 'ls_x', runId: 'r', platform: 'web', deviceId: 'd', outputDir: path.join(os.tmpdir(), 'does-not-exist-paritest', 'x') };
    await expect(factory(launch)).rejects.toThrow(); // cwd does not exist, so the npx spawn fails
    expect(logs.some((l) => /could not install @playwright\/mcp@0\.0\.86 \(getaddrinfo ENOTFOUND/.test(l) && /falling back to npx/.test(l))).toBe(true);
  });

  it('strips filename so screenshots come back inline as evidence', () => {
    const lease = {} as LeaseInfo;
    expect(pinPlaywrightArgs(lease, 'browser_take_screenshot', { scale: 'css', filename: 'x.png' })).toEqual({ scale: 'css' });
    expect(pinPlaywrightArgs(lease, 'browser_click', { target: 'e1', filename: 'kept' })).toEqual({ target: 'e1', filename: 'kept' });
  });
});

/** All descendants of a pid (Windows via CIM, elsewhere via ps). */
function descendants(pid: number): number[] {
  const rows =
    process.platform === 'win32'
      ? execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'], { encoding: 'utf8' })
      : execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  const children = new Map<number, number[]>();
  for (const line of rows.split(/\r?\n/)) {
    const [c, p] = line.trim().split(/\s+/).map(Number);
    if (!c || p === undefined) continue;
    children.set(p, [...(children.get(p) ?? []), c]);
  }
  const out: number[] = [];
  const walk = (p: number) => (children.get(p) ?? []).forEach((c) => (out.push(c), walk(c)));
  walk(pid);
  return out;
}

// Real browsers through the pinned @playwright/mcp. Slow, needs network on first run: opt in with PARITEST_E2E=1.
// Drivers are installed once into a stable temp folder so repeated runs reuse them.
describe.runIf(process.env.PARITEST_E2E === '1')('playwright driver end to end', () => {
  const dataDir = path.join(os.tmpdir(), 'paritest-e2e-plugin-data');
  let http: Server;
  let base: string;
  beforeAll(async () => {
    http = createHttpServer((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><title>t</title><button data-testid="upgrade-button" onclick="document.body.insertAdjacentHTML(\'beforeend\', \'<div data-testid=paywall>Paywall</div>\')">Go Premium</button>');
    });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => http.close(() => r())));

  function setup(factoryOptions: Parameters<typeof createPlaywrightFactory>[0]) {
    const { ctx, cleanup } = testContext();
    const sessions: DriverSession[] = [];
    const inner = createPlaywrightFactory({ ...factoryOptions, log: () => {} });
    const gateway = new DriverGateway(ctx, {
      factory: async (l) => {
        const s = await inner(l);
        sessions.push(s);
        return s;
      },
      allowedHosts: ['127.0.0.1'],
      pinArgs: pinPlaywrightArgs,
    });
    saveSpec(ctx, fixture('paywall-monthly.yaml'));
    const { runId } = createRun(ctx, { specIds: ['paywall-monthly-purchase'], platforms: ['web', 'web:iphone-webkit'], mode: 'agentic' });
    return { ctx, cleanup, gateway, sessions, runId };
  }

  it('installs the pin under plugin data, starts it with node, drives by testId and records evidence', async () => {
    const { ctx, cleanup, gateway, sessions, runId } = setup({ dataDir });
    try {
      const [a, b] = await Promise.all([gateway.lease({ runId, platform: 'web' }), gateway.lease({ runId, platform: 'web' })]);
      expect(sessions.map((s) => s.launcher)).toEqual(['node', 'node']);
      const meta = { specId: 'paywall-monthly-purchase', stepId: 'open-paywall' };

      await gateway.call(a.leaseId, 'browser_navigate', { url: base }, meta);
      await gateway.call(b.leaseId, 'browser_navigate', { url: 'about:blank' });
      const click = await gateway.call(a.leaseId, 'browser_click', { target: "getByTestId('upgrade-button')" }, meta);
      expect(click.isError).toBeFalsy();
      const has = (r: Awaited<ReturnType<typeof gateway.call>>) => JSON.stringify(r.content);
      expect(has(await gateway.call(a.leaseId, 'browser_evaluate', { function: "() => !!document.querySelector('[data-testid=paywall]')" }))).toContain('true');
      expect(has(await gateway.call(b.leaseId, 'browser_evaluate', { function: "() => !!document.querySelector('[data-testid=paywall]')" }))).toContain('false');

      await gateway.call(a.leaseId, 'browser_take_screenshot', { scale: 'css', filename: 'ignored.png' }, { ...meta, phase: 'after' });
      const ev = ctx.repos().evidence.forTarget({ runId, specId: 'paywall-monthly-purchase', platform: 'web' });
      expect(readFileSync(path.join(ctx.dataDir, 'runs', runId, ev[0]!.path)).subarray(1, 4).toString()).toBe('PNG');
      await expect(gateway.call(a.leaseId, 'browser_navigate', { url: 'https://example.com' })).rejects.toThrow(/blocked by paritest safety/);
    } finally {
      await gateway.releaseAll();
      cleanup();
    }
  }, 300_000);

  it('browser_close gives the next navigation a fresh, empty browser (explore reproduction relies on it)', async () => {
    const { cleanup, gateway, runId } = setup({ dataDir });
    try {
      const l = await gateway.lease({ runId, platform: 'web' });
      const read = async () => JSON.stringify((await gateway.call(l.leaseId, 'browser_evaluate', { function: "() => ({ ls: localStorage.getItem('k'), ck: document.cookie })" })).content);
      await gateway.call(l.leaseId, 'browser_navigate', { url: base });
      await gateway.call(l.leaseId, 'browser_evaluate', { function: "() => { localStorage.setItem('k', 'v'); document.cookie = 'c=1; path=/'; }" });
      expect(await read()).toContain('c=1');
      await gateway.call(l.leaseId, 'browser_close', {});
      await gateway.call(l.leaseId, 'browser_navigate', { url: base });
      const after = await read();
      expect(after).not.toContain('c=1');
      expect(after).not.toContain('\\"v\\"');
    } finally {
      await gateway.releaseAll();
      cleanup();
    }
  }, 300_000);

  it('runs the WebKit iPhone profile', async () => {
    const { cleanup, gateway, runId } = setup({ dataDir });
    try {
      const l = await gateway.lease({ runId, platform: 'web:iphone-webkit' });
      await gateway.call(l.leaseId, 'browser_navigate', { url: base });
      const ua = await gateway.call(l.leaseId, 'browser_evaluate', { function: '() => navigator.userAgent' });
      expect(JSON.stringify(ua.content)).toMatch(/iPhone/);
      expect(JSON.stringify(ua.content)).toMatch(/AppleWebKit/);
    } finally {
      await gateway.releaseAll();
      cleanup();
    }
  }, 300_000);

  it.each([
    ['node', { dataDir }],
    ['npx', {}],
  ] as const)('leaves no orphan processes after release (%s launcher)', async (mode, options) => {
    const { cleanup, gateway, sessions, runId } = setup(options);
    try {
      const l = await gateway.lease({ runId, platform: 'web' });
      expect(sessions[0]!.launcher).toBe(mode);
      await gateway.call(l.leaseId, 'browser_navigate', { url: base }); // starts the browser
      const root = sessions[0]!.pid!;
      const tree = [root, ...descendants(root)];
      expect(tree.length).toBeGreaterThan(2); // driver + browser processes
      await gateway.release(l.leaseId);
      await new Promise((r) => setTimeout(r, 1000));
      expect(tree.filter(isAlive)).toEqual([]);
    } finally {
      await gateway.releaseAll();
      cleanup();
    }
  }, 300_000);
});
