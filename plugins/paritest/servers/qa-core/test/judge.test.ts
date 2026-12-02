import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Context } from '../src/context.js';
import { diffId, listEvidence, runParity, setVerdict } from '../src/tools/judge.js';
import { attachEvidence, recordObservation, recordStep } from '../src/tools/record.js';
import { createRun } from '../src/tools/run.js';
import { saveSpec } from '../src/spec/store.js';
import { fixture, testContext } from './helpers.js';

const SPEC = 'paywall-monthly-purchase';
const P = ['web:desktop-chrome', 'web:iphone-webkit', 'web:pixel-chrome'];
let ctx: Context;
let cleanup: () => void;
let runId: string;

beforeEach(() => {
  ({ ctx, cleanup } = testContext());
  saveSpec(ctx, fixture('paywall-monthly.yaml'));
  runId = createRun(ctx, { specIds: [SPEC], platforms: P, mode: 'agentic' }).runId;
});
afterEach(() => cleanup());

const t = (platform: string) => ({ runId, specId: SPEC, platform });

/** Records the whole spec on a platform with the given observed values. */
function record(platform: string, values: { price?: string | null; trial?: string | null; restore?: string | null }) {
  const ev = (stepId: string) => attachEvidence(ctx, { ...t(platform), stepId, kind: 'a11y_tree', text: `- tree of ${stepId} on ${platform}`, meta: { phase: 'after' } }).id;
  const ids: Record<string, string> = {};
  for (const stepId of ['open-paywall', 'read-plans', 'purchase']) {
    ids[stepId] = ev(stepId);
    recordStep(ctx, { ...t(platform), stepId, status: 'done', evidenceIds: [ids[stepId]!], note: `RUNNER SAYS: looks great on ${platform}` });
  }
  const o = (key: string, raw: string | null) => recordObservation(ctx, { ...t(platform), stepId: 'read-plans', key, rawValue: raw, evidenceId: ids['read-plans'] });
  o('monthly_price', values.price === undefined ? '$4.99 / month' : values.price);
  o('trial_text', values.trial === undefined ? '7-day free trial' : values.trial);
  o('restore_button', values.restore === undefined ? 'present' : values.restore);
  return ids;
}

describe('evidence_list', () => {
  it('gives the oracle evidence, observations and outcomes, never runner notes', () => {
    record('web:desktop-chrome', {});
    const out = listEvidence(ctx, t('web:desktop-chrome'), { stepIds: ['read-plans'] });
    expect(JSON.stringify(out)).not.toContain('RUNNER SAYS');
    expect(out.steps).toEqual([{ stepId: 'read-plans', status: 'done' }]);
    expect(out.evidence).toHaveLength(1);
    expect(out.evidence[0]).toMatchObject({ stepId: 'read-plans', kind: 'a11y_tree', phase: 'after', text: '- tree of read-plans on web:desktop-chrome' });
    expect(String(out.evidence[0]!.path)).toMatch(/evidence[\\/]ev_[0-9a-f]{12}\.txt$/);
    expect(out.observations.map((o) => o.key)).toEqual(['monthly_price', 'restore_button', 'trial_text']);
  });
});

describe('verdict_set', () => {
  it('requires evidence from the assertion steps of the same target', () => {
    const chrome = record('web:desktop-chrome', {});
    const iphone = record('web:iphone-webkit', {});
    const base = { ...t('web:desktop-chrome'), assertionId: 'entitlement-active', verdict: 'pass' as const, confidence: 0.9, reasoning: 'premium badge visible' };
    expect(() => setVerdict(ctx, { ...base, evidenceIds: [] })).toThrow(/needs evidence/);
    expect(() => setVerdict(ctx, { ...base, evidenceIds: [iphone.purchase!] })).toThrow(/does not belong/);
    expect(() => setVerdict(ctx, { ...base, evidenceIds: [chrome['open-paywall']!] })).toThrow(/evidence_from steps \(purchase\)/);
    expect(() => setVerdict(ctx, { ...base, assertionId: 'nope', evidenceIds: [chrome.purchase!] })).toThrow(/no assertion "nope"/);
    setVerdict(ctx, { ...base, evidenceIds: [chrome.purchase!, chrome['open-paywall']!] });
    setVerdict(ctx, { ...base, verdict: 'inconclusive', confidence: 0.4, evidenceIds: [chrome.purchase!] }); // judging again replaces
    expect(ctx.repos().verdicts.forRun(runId)).toEqual([expect.objectContaining({ platform: 'web:desktop-chrome', verdict: 'inconclusive', evidenceIds: [chrome.purchase] })]);
  });

  it('accepts evidence an assertion step reused from an earlier step', () => {
    // A runner reads the screen the previous step left and cites that tree instead of taking a new one.
    const k = t('web:pixel-chrome');
    const tree = attachEvidence(ctx, { ...k, stepId: 'open-paywall', kind: 'a11y_tree', text: '- paywall', meta: { phase: 'after' } }).id;
    recordStep(ctx, { ...k, stepId: 'open-paywall', status: 'done', evidenceIds: [tree] });
    const base = { ...k, assertionId: 'entitlement-active', verdict: 'fail' as const, confidence: 0.9, reasoning: 'no badge', evidenceIds: [tree] };
    expect(() => setVerdict(ctx, base)).toThrow(/evidence_from steps/);
    recordStep(ctx, { ...k, stepId: 'purchase', status: 'done', evidenceIds: [tree] });
    setVerdict(ctx, base);
    expect(ctx.repos().verdicts.forRun(runId)).toEqual([expect.objectContaining({ platform: 'web:pixel-chrome', verdict: 'fail' })]);
    const listed = listEvidence(ctx, k, { stepIds: ['purchase'] });
    expect(listed.evidence).toEqual([expect.objectContaining({ evidenceId: tree, stepId: 'open-paywall', alsoUsedBy: ['purchase'] })]);
  });

  it('links evidence through the observations of a read step', () => {
    const k = t('web:pixel-chrome');
    const tree = attachEvidence(ctx, { ...k, stepId: 'open-paywall', kind: 'a11y_tree', text: '- paywall', meta: { phase: 'after' } }).id;
    recordObservation(ctx, { ...k, stepId: 'read-plans', key: 'monthly_price', rawValue: '$4.99 / month', evidenceId: tree });
    expect(listEvidence(ctx, k, { stepIds: ['read-plans'] }).evidence.map((e) => e.evidenceId)).toEqual([tree]);
  });
});

describe('parity_diff', () => {
  it('stores real and expected diffs with stable ids, keeps annotations across recomputes and drops resolved diffs', () => {
    record('web:desktop-chrome', {});
    record('web:iphone-webkit', { trial: 'Invalid Date', restore: null }); // restore may be absent on web: expected
    record('web:pixel-chrome', { price: null });

    const [first] = runParity(ctx, runId);
    expect(first!.platforms).toEqual(P);
    expect(first!.realDiffs.map((d) => d.key).sort()).toEqual(['monthly_price', 'trial_text']);
    expect(first!.expectedDiffs.map((d) => d.key)).toEqual(['restore_button']);
    const trial = first!.realDiffs.find((d) => d.key === 'trial_text')!;
    expect(trial.diffId).toBe(diffId(runId, SPEC, 'trial_text'));

    // The analyst decides the price gap is expected after all.
    const priceId = diffId(runId, SPEC, 'monthly_price');
    ctx.repos().diffs.annotate(priceId, true, 'pixel profile hides prices by design', 'now');

    // The trial text gets fixed and parity is recomputed.
    recordObservation(ctx, { ...t('web:iphone-webkit'), stepId: 'read-plans', key: 'trial_text', rawValue: '7-day free trial' });
    const [second] = runParity(ctx, runId);
    expect(second!.realDiffs).toEqual([]);
    expect(second!.expectedDiffs.map((d) => [d.key, d.analystNote])).toEqual([
      ['monthly_price', 'pixel profile hides prices by design'],
      ['restore_button', null],
    ]);
    expect(ctx.repos().diffs.get(trial.diffId)).toBeUndefined();
  });

  it('rejects unknown runs and specs not in the run', () => {
    expect(() => runParity(ctx, 'run_nope')).toThrow(/unknown run/);
    expect(() => runParity(ctx, runId, 'other-spec')).toThrow(/does not include spec/);
  });
});

describe('reports with verdicts and parity', () => {
  it('renders an escaped single-file HTML grid with red frames on real differences, and md sections', async () => {
    const { renderReport } = await import('../src/tools/report.js');
    const { oddPlatforms } = await import('../src/report/html.js');
    const { readFileSync } = await import('node:fs');
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    for (const p of P) {
      record(p, p === 'web:iphone-webkit' ? { trial: '<img src=x onerror=alert(1)>' } : {});
      attachEvidence(ctx, { ...t(p), stepId: 'read-plans', kind: 'screenshot', bytes: Buffer.from(PNG, 'base64'), extension: 'png', meta: { phase: 'after' } });
    }
    const chrome = ctx.repos().evidence.forTarget(t('web:desktop-chrome')).find((e) => e.stepId === 'purchase')!;
    setVerdict(ctx, { ...t('web:desktop-chrome'), assertionId: 'entitlement-active', verdict: 'pass', confidence: 0.95, reasoning: 'premium-badge is in the tree', evidenceIds: [chrome.id] });
    runParity(ctx, runId);

    const html = readFileSync(renderReport(ctx, runId, 'html').path, 'utf8');
    expect(html).not.toContain('<img src=x onerror');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html.match(/<div class="shot diff">/g)).toHaveLength(1); // only the iPhone read-plans cell
    expect(html).toContain('data:image/png;base64,');
    expect(html).toMatch(/<b>1<\/b>cross-platform difference</);
    // Disagreements are amber, failed assertions stay red; the report carries the paritest icon.
    expect(html).toContain('<div class="tile diff"><b>1</b>');
    expect(html).toContain('--diff:#f5b83d');
    expect(html).toMatch(/<link rel="icon" href="data:image\/svg\+xml,[^"]+">/);
    expect(html).toContain('pill ok">pass</span>');

    const md = readFileSync(renderReport(ctx, runId, 'md').path, 'utf8');
    expect(md).toContain('### Parity');
    expect(md).toMatch(/- ❗ \*\*difference\*\* — `trial_text` differs/);
    expect(md).toContain('| `entitlement-active` | ✅ pass (95%)');

    const d = ctx.repos().diffs.forRun(runId)[0]!;
    expect(oddPlatforms(d, P)).toEqual(['web:iphone-webkit']);
  });
});

describe('oddPlatforms', () => {
  it('frames the degraded platforms even when they are the majority, else the minority', async () => {
    const { oddPlatforms } = await import('../src/report/html.js');
    const diff = (values: Record<string, string | null>) =>
      ({ valuesByPlatform: Object.fromEntries(Object.entries(values).map(([p, v]) => [p, { raw: v, normalized: v }])) }) as never;
    // A bug on both phones is still on the phones.
    expect(oddPlatforms(diff({ d: 'visible', i: 'clipped', p: 'clipped' }), ['d', 'i', 'p'])).toEqual(['i', 'p']);
    expect(oddPlatforms(diff({ d: 'USD 39.99 /year', i: null, p: 'USD 39.99 /year' }), ['d', 'i', 'p'])).toEqual(['i']);
    // Pure value difference: the minority.
    expect(oddPlatforms(diff({ d: 'Dec 6', i: 'Invalid Date', p: 'Dec 6' }), ['d', 'i', 'p'])).toEqual(['i']);
    // Two platforms that disagree: both.
    expect(oddPlatforms(diff({ d: 'a', i: 'b' }), ['d', 'i'])).toEqual(['d', 'i']);
  });
});

describe('escInline', () => {
  it('turns backticks into code after escaping', async () => {
    const { escInline } = await import('../src/report/html.js');
    expect(escInline('`trial_end` reads "<b>"')).toBe('<code>trial_end</code> reads &quot;&lt;b&gt;&quot;');
  });
});

describe('findings in reports', () => {
  it('lists findings, most severe first, escaped', async () => {
    const { renderReport } = await import('../src/tools/report.js');
    const { readFileSync } = await import('node:fs');
    record('web:desktop-chrome', {});
    ctx.repos().findings.insert({ id: 'fd_000000000001', runId, category: 'flaky', severity: 'low', title: 'restore is flaky', bodyMd: 'fails 1 of 3', linkedVerdicts: [], linkedDiffs: [], createdAt: '2026-01-01' });
    ctx.repos().findings.insert({ id: 'fd_000000000002', runId, category: 'product_bug', severity: 'high', title: '<b>Invalid Date</b> on iPhone', bodyMd: '**Observed** x', linkedVerdicts: [], linkedDiffs: [], createdAt: '2026-01-02' });
    const html = readFileSync(renderReport(ctx, runId, 'html').path, 'utf8');
    expect(html).toContain('<h2>Findings</h2>');
    expect(html.indexOf('Invalid Date')).toBeLessThan(html.indexOf('restore is flaky'));
    expect(html).toContain('&lt;b&gt;Invalid Date&lt;/b&gt;');
    const md = readFileSync(renderReport(ctx, runId, 'md').path, 'utf8');
    expect(md).toContain('- **high** · product bug · <b>Invalid Date</b> on iPhone (`fd_000000000002`)');
  });
});

describe('run_finish computes parity', () => {
  it('stores the diffs of a run without an analyst', async () => {
    const { finishRun } = await import('../src/tools/run.js');
    record('web:desktop-chrome', {});
    record('web:iphone-webkit', { trial: 'Invalid Date' });
    record('web:pixel-chrome', {});
    const fin = await finishRun(ctx, runId);
    expect(fin.parity).toEqual({ realDiffs: 1, expectedDiffs: 0 });
    expect(ctx.repos().diffs.forRun(runId).map((d) => d.key)).toEqual(['trial_text']);
  });
});
