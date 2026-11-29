// M2 acceptance: one spec on three web profiles in parallel, and no lease can see another
// lease's browser state. Real browsers: opt in with PARITEST_E2E=1.
import { execFileSync } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DriverGateway, type DriverSession } from '../src/driver/gateway.js';
import { createPlaywrightFactory, pinPlaywrightArgs } from '../src/driver/playwright.js';
import { saveSpec } from '../src/spec/store.js';
import { createRun } from '../src/tools/run.js';
import { fixture, testContext } from './helpers.js';

const PROFILES = ['web:desktop-chrome', 'web:iphone-webkit', 'web:pixel-chrome'] as const;

/** Working set (MB) of a process tree; Windows only, used for the §3.7 measurement log. */
function treeMemoryMb(pid: number): number | undefined {
  if (process.platform !== 'win32') return undefined;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)" }'], { encoding: 'utf8' });
  const rows = out.split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 3);
  const kids = new Map<number, number[]>();
  const ws = new Map<number, number>();
  for (const [c, p, w] of rows) {
    kids.set(p!, [...(kids.get(p!) ?? []), c!]);
    ws.set(c!, w!);
  }
  let total = 0;
  const walk = (p: number) => {
    total += ws.get(p) ?? 0;
    (kids.get(p) ?? []).forEach(walk);
  };
  walk(pid);
  return Math.round(total / 1024 / 1024);
}

describe.runIf(process.env.PARITEST_E2E === '1')('web profiles in parallel', () => {
  let http: Server;
  let base: string;
  beforeAll(async () => {
    http = createHttpServer((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>t</title><div data-testid="home">home</div>');
    });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => http.close(() => r())));

  it('runs three profiles side by side without sharing browser state', async () => {
    const { ctx, cleanup } = testContext();
    const sessions = new Map<string, DriverSession>();
    const inner = createPlaywrightFactory({ dataDir: path.join(os.tmpdir(), 'paritest-e2e-plugin-data'), log: () => {} });
    const gateway = new DriverGateway(ctx, {
      factory: async (l) => {
        const s = await inner(l);
        sessions.set(l.leaseId, s);
        return s;
      },
      allowedHosts: ['127.0.0.1'],
      pinArgs: pinPlaywrightArgs,
    });
    try {
      saveSpec(ctx, fixture('paywall-monthly.yaml'));
      const { runId, targets } = createRun(ctx, { specIds: ['paywall-monthly-purchase'], platforms: [...PROFILES], mode: 'agentic' });
      expect(targets.map((t) => t.platform)).toEqual([...PROFILES]); // the spec's bare `web` covers every profile

      const started = Date.now();
      const leases = await Promise.all(PROFILES.map((platform) => gateway.lease({ runId, platform })));
      const leaseMs = Date.now() - started;
      const evalIn = async (leaseId: string, fn: string) => {
        const r = await gateway.call(leaseId, 'browser_evaluate', { function: fn });
        const text = (r.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('\n');
        const m = text.match(/### Result\s*\n([\s\S]*?)(\n###|$)/);
        return JSON.parse((m ? m[1]! : text).trim()) as unknown;
      };

      // Same page in all three browsers, in parallel.
      await Promise.all(leases.map((l) => gateway.call(l.leaseId, 'browser_navigate', { url: base }, { specId: 'paywall-monthly-purchase', stepId: 'open-paywall' })));
      const firstPageMs = Date.now() - started;

      // Each profile is what it claims to be.
      const info = await Promise.all(leases.map((l) => evalIn(l.leaseId, '() => ({ ua: navigator.userAgent, width: window.innerWidth, touch: navigator.maxTouchPoints > 0, touchEvents: "ontouchstart" in window, coarse: matchMedia("(pointer: coarse)").matches })'))) as { ua: string; width: number; touch: boolean; touchEvents: boolean; coarse: boolean }[];
      expect(info[0]!.ua).toMatch(/Chrome\//);
      expect(info[0]!.touchEvents || info[0]!.coarse).toBe(false);
      expect(info[0]!.width).toBeGreaterThanOrEqual(1024);
      expect(info[1]!.ua).toMatch(/iPhone/);
      expect(info[1]!.width).toBeLessThan(500);
      // WebKit's iPhone emulation reports maxTouchPoints 0 but has touch events and a coarse pointer.
      expect(info[1]!.touchEvents && info[1]!.coarse).toBe(true);
      expect(info[2]!.ua).toMatch(/Android.*Pixel 7/);
      expect(info[2]!.width).toBeLessThan(500);
      expect(info[2]!.touchEvents && info[2]!.coarse).toBe(true);

      // Each lease writes a cookie, localStorage and a DOM marker of its own ...
      await Promise.all(
        leases.map((l, i) =>
          evalIn(l.leaseId, `() => { document.cookie = 'lease=${i}; path=/'; localStorage.setItem('lease', '${i}'); document.body.dataset.lease = '${i}'; return true; }`),
        ),
      );
      // ... and after a reload sees only its own.
      await Promise.all(leases.map((l) => gateway.call(l.leaseId, 'browser_navigate', { url: base })));
      const seen = (await Promise.all(
        leases.map((l) => evalIn(l.leaseId, '() => ({ cookie: document.cookie, storage: localStorage.getItem("lease"), dom: document.body.dataset.lease ?? null })')),
      )) as { cookie: string; storage: string | null; dom: string | null }[];
      seen.forEach((s, i) => {
        expect(s.cookie).toBe(`lease=${i}`);
        expect(s.storage).toBe(String(i));
        expect(s.dom).toBeNull(); // the reload cleared the DOM marker: no shared page either
      });

      // Evidence and trace stay with their own target.
      for (const [i, l] of leases.entries()) {
        await gateway.call(l.leaseId, 'browser_take_screenshot', { scale: 'css' }, { specId: 'paywall-monthly-purchase', stepId: 'open-paywall', phase: 'after' });
        const ev = ctx.repos().evidence.forTarget({ runId, specId: 'paywall-monthly-purchase', platform: PROFILES[i]! });
        expect(ev.map((e) => e.meta.leaseId)).toEqual([l.leaseId]);
      }

      const memory = leases.map((l) => treeMemoryMb(sessions.get(l.leaseId)!.pid!));
      ctx.log(`3 parallel leases ready in ${leaseMs} ms, first page in ${firstPageMs} ms, working set MB per lease: ${memory.join(', ')}`);
      console.log(`[measure] 3 parallel web leases: ready ${leaseMs} ms, first page ${firstPageMs} ms, working set MB ${PROFILES.map((p, i) => `${p}=${memory[i]}`).join(' ')}`);
    } finally {
      await gateway.releaseAll();
      cleanup();
    }
  }, 300_000);
});
