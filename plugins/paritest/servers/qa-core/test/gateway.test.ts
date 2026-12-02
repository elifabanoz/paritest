import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Context } from '../src/context.js';
import { DriverGateway } from '../src/driver/gateway.js';
import { saveSpec } from '../src/spec/store.js';
import { createRun } from '../src/tools/run.js';
import { fakeDriverFactory, type FakeDriverLog } from './fake-driver.js';
import { fixture, testContext } from './helpers.js';

const SPEC = 'paywall-monthly-purchase';
let ctx: Context;
let cleanup: () => void;
let gateway: DriverGateway;
let log: FakeDriverLog;
let runId: string;

beforeEach(() => {
  ({ ctx, cleanup } = testContext());
  const fake = fakeDriverFactory();
  log = fake.log;
  gateway = new DriverGateway(ctx, {
    factory: fake.factory,
    allowedHosts: ['localhost'],
    pinArgs: (lease, tool, args) => (tool.startsWith('mobile_') ? { ...args, device: lease.deviceId } : args),
  });
  saveSpec(ctx, fixture('paywall-monthly.yaml'));
  runId = createRun(ctx, { specIds: [SPEC], platforms: ['web', 'android'], mode: 'agentic' }).runId;
});
afterEach(async () => {
  await gateway.releaseAll();
  cleanup();
});

const traceLines = () =>
  readFileSync(path.join(ctx.dataDir, 'runs', runId, 'trace.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);

describe('driver gateway', () => {
  it('starts one isolated driver per lease with its own output folder', async () => {
    const a = await gateway.lease({ runId, platform: 'web' });
    const b = await gateway.lease({ runId, platform: 'web' });
    expect(a.leaseId).not.toBe(b.leaseId);
    expect(a.deviceId).not.toBe(b.deviceId);
    expect(log.launches.map((l) => l.leaseId)).toEqual([a.leaseId, b.leaseId]);
    expect(existsSync(log.launches[0]!.outputDir)).toBe(true);
    expect(log.launches[0]!.outputDir).toBe(path.join(ctx.dataDir, 'runs', runId, 'driver', a.leaseId));
  });

  it('keeps calls of parallel leases apart', async () => {
    const a = await gateway.lease({ runId, platform: 'web' });
    const b = await gateway.lease({ runId, platform: 'web' });
    await Promise.all([
      gateway.call(a.leaseId, 'browser_navigate', { url: 'http://localhost:8081/a' }),
      gateway.call(b.leaseId, 'browser_navigate', { url: 'http://localhost:8081/b' }),
    ]);
    const snapA = await gateway.call(a.leaseId, 'browser_snapshot', {});
    const snapB = await gateway.call(b.leaseId, 'browser_snapshot', {});
    expect((snapA.content![0] as { text: string }).text).toContain('/a');
    expect((snapB.content![0] as { text: string }).text).toContain('/b');
  });

  it('enforces the device mutex for fixed devices and frees it on release', async () => {
    const a = await gateway.lease({ runId, platform: 'android', deviceId: 'emulator-5554' });
    await expect(gateway.lease({ runId, platform: 'android', deviceId: 'emulator-5554' })).rejects.toThrow(/already leased by ls_/);
    await gateway.release(a.leaseId);
    expect(log.closed).toEqual([a.leaseId]);
    await expect(gateway.lease({ runId, platform: 'android', deviceId: 'emulator-5554' })).resolves.toMatchObject({ deviceId: 'emulator-5554' });
  });

  it('refuses platforms the run has no target for, and unknown leases', async () => {
    await expect(gateway.lease({ runId, platform: 'ios' })).rejects.toThrow(/no targets on platform "ios"/);
    await expect(gateway.call('ls_nope', 'browser_snapshot', {})).rejects.toThrow(/unknown or released lease/);
  });

  it('blocks navigation outside allowedHosts before it reaches the driver', async () => {
    const l = await gateway.lease({ runId, platform: 'web' });
    await expect(gateway.call(l.leaseId, 'browser_navigate', { url: 'https://evil.example.com' }, { specId: SPEC, stepId: 'open-paywall' })).rejects.toThrow(
      /blocked by paritest safety: host "evil.example.com"/,
    );
    await expect(gateway.call(l.leaseId, 'browser_navigate', { url: 'file:///etc/passwd' })).rejects.toThrow(/scheme file:/);
    expect(log.calls.filter((c) => c.tool === 'browser_navigate')).toEqual([]);
    expect(traceLines().filter((t) => t.event === 'blocked')).toHaveLength(2);
  });

  it('attaches screenshots and snapshots as evidence for the step and traces every call', async () => {
    const l = await gateway.lease({ runId, platform: 'web' });
    const meta = { specId: SPEC, stepId: 'open-paywall', phase: 'before' };
    const shot = await gateway.call(l.leaseId, 'browser_take_screenshot', {}, meta);
    const snap = await gateway.call(l.leaseId, 'browser_snapshot', {}, meta);
    const note = (r: typeof shot) => (r.content!.at(-1) as { text: string }).text;
    expect(note(shot)).toMatch(/^\[paritest\] attached as evidence: ev_[0-9a-f]{12}$/);
    expect(note(snap)).toMatch(/attached as evidence: ev_/);

    const evidence = ctx.repos().evidence.forTarget({ runId, specId: SPEC, platform: 'web' });
    expect(evidence.map((e) => [e.kind, e.stepId, e.meta.phase])).toEqual([
      ['screenshot', 'open-paywall', 'before'],
      ['a11y_tree', 'open-paywall', 'before'],
    ]);
    const png = readFileSync(path.join(ctx.dataDir, 'runs', runId, evidence[0]!.path));
    expect(png.subarray(1, 4).toString()).toBe('PNG');

    const calls = traceLines().filter((t) => t.event === 'call');
    expect(calls.map((c) => [c.tool, c.specId, c.stepId, (c.evidenceIds as string[]).length])).toEqual([
      ['browser_take_screenshot', SPEC, 'open-paywall', 1],
      ['browser_snapshot', SPEC, 'open-paywall', 1],
    ]);
  });

  it('captures screenshot and tree in one call, on web and Android, without sending the image back', async () => {
    const web = await gateway.lease({ runId, platform: 'web' });
    const r = await gateway.capture(web.leaseId, { specId: SPEC, stepId: 'read-plans', phase: 'after' });
    const texts = r.content!.map((c) => (c as { text: string }).text);
    expect(r.content!.some((c) => c.type === 'image')).toBe(false);
    expect(texts[0]).toBe('[paritest] screenshot stored as evidence (not shown to runners)');
    expect(texts).toContainEqual(expect.stringContaining('button "Go Premium"'));
    expect(texts.at(-1)).toMatch(/^\[paritest\] attached as evidence: ev_[0-9a-f]{12} \(screenshot\), ev_[0-9a-f]{12} \(a11y_tree\)$/);
    expect(ctx.repos().evidence.forTarget({ runId, specId: SPEC, platform: 'web' }).map((e) => [e.kind, e.stepId, e.meta.phase, e.meta.tool])).toEqual([
      ['screenshot', 'read-plans', 'after', 'browser_take_screenshot'],
      ['a11y_tree', 'read-plans', 'after', 'browser_snapshot'],
    ]);
    // Tree only (the "before" look at a step).
    const before = await gateway.capture(web.leaseId, { specId: SPEC, stepId: 'purchase', phase: 'before' }, { screenshot: false });
    expect((before.content!.at(-1) as { text: string }).text).toMatch(/ev_[0-9a-f]{12} \(a11y_tree\)$/);

    const phone = await gateway.lease({ runId, platform: 'android' });
    await gateway.capture(phone.leaseId, { specId: SPEC, stepId: 'read-plans', phase: 'after' });
    expect(log.calls.filter((c) => c.leaseId === phone.leaseId).map((c) => [c.tool, c.args.device])).toEqual([
      ['mobile_take_screenshot', phone.deviceId],
      ['mobile_list_elements_on_screen', phone.deviceId],
    ]);
    expect(ctx.repos().evidence.forTarget({ runId, specId: SPEC, platform: 'android' }).map((e) => e.kind)).toEqual(['screenshot', 'a11y_tree']);
  });

  it('does not attach evidence without a spec, and validates spec and step ids', async () => {
    const l = await gateway.lease({ runId, platform: 'web' });
    const r = await gateway.call(l.leaseId, 'browser_take_screenshot', {});
    expect(r.content).toHaveLength(1);
    await expect(gateway.call(l.leaseId, 'browser_snapshot', {}, { specId: SPEC, stepId: 'nope' })).rejects.toThrow(/has no step "nope"/);
    await expect(gateway.call(l.leaseId, 'browser_snapshot', {}, { stepId: 'open-paywall' })).rejects.toThrow(/stepId needs specId/);
  });

  it('pins the device argument to the leased device', async () => {
    const l = await gateway.lease({ runId, platform: 'android', deviceId: 'emulator-5554' });
    await gateway.call(l.leaseId, 'mobile_tap', { device: 'emulator-9999', x: 1, y: 2 });
    expect(log.calls.at(-1)).toMatchObject({ tool: 'mobile_tap', args: { device: 'emulator-5554' } });
  });

  it('lists driver tools and releases everything on shutdown', async () => {
    const l = await gateway.lease({ runId, platform: 'web' });
    expect((await gateway.tools(l.leaseId)).map((t) => t.name)).toContain('browser_snapshot');
    await gateway.releaseAll();
    expect(gateway.active()).toEqual([]);
    expect(ctx.repos().leases.activeForRun(runId)).toEqual([]);
  });
});

describe('run_finish', () => {
  it('releases every lease of the run that is still active', async () => {
    const { finishRun } = await import('../src/tools/run.js');
    const a = await gateway.lease({ runId, platform: 'web' });
    const b = await gateway.lease({ runId, platform: 'android', deviceId: 'emulator-5554' });
    await gateway.release(a.leaseId);
    const fin = await finishRun(ctx, runId, gateway);
    expect(fin.releasedLeases).toEqual([b.leaseId]);
    expect(log.closed.sort()).toEqual([a.leaseId, b.leaseId].sort());
    expect(gateway.active()).toEqual([]);
    expect(ctx.repos().leases.activeForRun(runId)).toEqual([]);
    expect(fin.status).toBe('finished');
  });
});

describe('trace redaction', () => {
  it('masks values typed into sensitive fields but keeps ordinary input', async () => {
    const { redactArgs } = await import('../src/driver/gateway.js');
    expect(redactArgs({ target: "getByTestId('login-password')", text: 'paritest123' })).toEqual({ target: "getByTestId('login-password')", text: '***' });
    expect(redactArgs({ target: "getByTestId('login-email')", text: 'qa@example.com' })).toEqual({ target: "getByTestId('login-email')", text: 'qa@example.com' });
    expect(redactArgs({ fields: [{ name: 'Password', target: 'e5', type: 'textbox', value: 's3cret' }, { name: 'Email', target: 'e4', type: 'textbox', value: 'a@b.c' }] })).toEqual({
      fields: [{ name: 'Password', target: 'e5', type: 'textbox', value: '***' }, { name: 'Email', target: 'e4', type: 'textbox', value: 'a@b.c' }],
    });
    expect(redactArgs({ url: 'http://localhost', apiKey: 'k', token: 't' })).toEqual({ url: 'http://localhost', apiKey: '***', token: '***' });
  });
});
