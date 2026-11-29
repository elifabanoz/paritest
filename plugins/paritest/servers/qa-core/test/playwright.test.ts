import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DriverGateway, type LeaseInfo } from '../src/driver/gateway.js';
import { assertPinned, createPlaywrightFactory, npxCommand, pinPlaywrightArgs, playwrightArgs } from '../src/driver/playwright.js';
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

  it('uses npx.cmd on Windows only', () => {
    expect(npxCommand('win32')).toBe('npx.cmd');
    expect(npxCommand('linux')).toBe('npx');
  });

  it('builds isolated headless args per profile', () => {
    const out = path.resolve('/runs/r/driver/ls_1');
    expect(playwrightArgs('@playwright/mcp@0.0.86', { platform: 'web', outputDir: out })).toEqual([
      '-y', '@playwright/mcp@0.0.86', '--isolated', '--headless', '--browser', 'chrome',
      '--output-dir', out, '--snapshot-mode', 'none', '--caps', 'testing',
    ]);
    const iphone = playwrightArgs('@playwright/mcp@0.0.86', { platform: 'web:iphone-webkit', outputDir: out });
    expect(iphone).toEqual(expect.arrayContaining(['--browser', 'webkit', '--device', 'iPhone 15']));
  });

  it('strips filename so screenshots come back inline as evidence', () => {
    const lease = {} as LeaseInfo;
    expect(pinPlaywrightArgs(lease, 'browser_take_screenshot', { scale: 'css', filename: 'x.png' })).toEqual({ scale: 'css' });
    expect(pinPlaywrightArgs(lease, 'browser_click', { target: 'e1', filename: 'kept' })).toEqual({ target: 'e1', filename: 'kept' });
  });
});

// Real Chrome through the pinned @playwright/mcp. Slow and needs a browser: opt in with PARITEST_E2E=1.
describe.runIf(process.env.PARITEST_E2E === '1')('playwright driver end to end', () => {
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

  it('leases two isolated browsers, drives one by testId and records evidence', async () => {
    const { ctx, cleanup } = testContext();
    const gateway = new DriverGateway(ctx, { factory: createPlaywrightFactory(), allowedHosts: ['127.0.0.1'], pinArgs: pinPlaywrightArgs });
    try {
      saveSpec(ctx, fixture('paywall-monthly.yaml'));
      const { runId } = createRun(ctx, { specIds: ['paywall-monthly-purchase'], platforms: ['web'], mode: 'agentic' });
      const [a, b] = await Promise.all([gateway.lease({ runId, platform: 'web' }), gateway.lease({ runId, platform: 'web' })]);
      const meta = { specId: 'paywall-monthly-purchase', stepId: 'open-paywall' };

      const tools = (await gateway.tools(a.leaseId)).map((t) => t.name);
      expect(tools).toEqual(expect.arrayContaining(['browser_navigate', 'browser_click', 'browser_snapshot', 'browser_take_screenshot', 'browser_generate_locator']));

      await gateway.call(a.leaseId, 'browser_navigate', { url: base }, meta);
      await gateway.call(b.leaseId, 'browser_navigate', { url: 'about:blank' });
      const click = await gateway.call(a.leaseId, 'browser_click', { target: "getByTestId('upgrade-button')" }, meta);
      expect(click.isError).toBeFalsy();
      const visible = await gateway.call(a.leaseId, 'browser_evaluate', { function: "() => !!document.querySelector('[data-testid=paywall]')" }, meta);
      expect(JSON.stringify(visible.content)).toContain('true');
      // Lease b never saw the click: separate browser.
      const other = await gateway.call(b.leaseId, 'browser_evaluate', { function: "() => !!document.querySelector('[data-testid=paywall]')" });
      expect(JSON.stringify(other.content)).toContain('false');

      await gateway.call(a.leaseId, 'browser_take_screenshot', { scale: 'css', filename: 'ignored.png' }, { ...meta, phase: 'after' });
      await gateway.call(a.leaseId, 'browser_snapshot', {}, { ...meta, phase: 'after' });
      const ev = ctx.repos().evidence.forTarget({ runId, specId: 'paywall-monthly-purchase', platform: 'web' });
      expect(ev.map((e) => e.kind)).toEqual(['screenshot', 'a11y_tree']);
      const png = readFileSync(path.join(ctx.dataDir, 'runs', runId, ev[0]!.path));
      expect(png.subarray(1, 4).toString()).toBe('PNG');

      await expect(gateway.call(a.leaseId, 'browser_navigate', { url: 'https://example.com' })).rejects.toThrow(/blocked by paritest safety/);
    } finally {
      await gateway.releaseAll();
      cleanup();
    }
  }, 120_000);
});
