import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { normalizeObservation } from '../src/normalize.js';
import { computeParity, type PlatformValue } from '../src/parity/diff.js';
import type { ObservationType, Spec } from '../src/spec/types.js';
import { fixture } from './helpers.js';

const P = ['web:desktop-chrome', 'web:iphone-webkit', 'web:pixel-chrome'];
const spec = (): Spec => parse(fixture('paywall-monthly.yaml')) as Spec;
const v = (type: ObservationType, raw: string | null): PlatformValue => ({ raw, normalized: normalizeObservation(type, raw) });

/** Same values everywhere unless overridden per platform. */
function obs(overrides: Record<string, Record<string, PlatformValue>> = {}) {
  const base = { monthly_price: v('price', '$4.99 / month'), trial_text: v('text', '7-day free trial'), restore_button: v('presence', 'present') };
  return Object.fromEntries(P.map((p) => [p, { ...base, ...(overrides[p] ?? {}) }]));
}
const allDone = Object.fromEntries(P.map((p) => [p, { 'open-paywall': 'done', 'read-plans': 'done', purchase: 'done' }]));

describe('computeParity', () => {
  it('reports nothing when every platform agrees (after normalization)', () => {
    const o = obs({ 'web:pixel-chrome': { monthly_price: v('price', 'US$ 4,99 per month'), trial_text: v('text', ' 7-day  free trial ') } });
    expect(computeParity({ spec: spec(), platforms: P, observations: o, stepStatus: allDone })).toEqual([]);
  });

  it('reports a real value difference with a one-sentence explanation', () => {
    const o = obs({ 'web:iphone-webkit': { trial_text: v('text', 'Invalid Date') } });
    const [d, ...rest] = computeParity({ spec: spec(), platforms: P, observations: o, stepStatus: allDone });
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ key: 'trial_text', stepId: 'read-plans', kind: 'value', expected: false, rule: null });
    expect(d!.explanation).toBe('`trial_text` differs — web:desktop-chrome, web:pixel-chrome: "7-day free trial"; web:iphone-webkit: "Invalid Date".');
  });

  it('applies may_be_absent only to the platforms the rule names', () => {
    // fixture: restore_button may be absent on [web]
    const s = spec();
    s.parity!.expected_differences![1]!.platforms = ['web:iphone-webkit'];
    const absentOnIphone = obs({ 'web:iphone-webkit': { restore_button: v('presence', null) } });
    expect(computeParity({ spec: s, platforms: P, observations: absentOnIphone, stepStatus: allDone })[0]).toMatchObject({ key: 'restore_button', kind: 'missing', expected: true, rule: 'may_be_absent' });
    const absentOnPixel = obs({ 'web:pixel-chrome': { restore_button: v('presence', null) } });
    expect(computeParity({ spec: s, platforms: P, observations: absentOnPixel, stepStatus: allDone })[0]).toMatchObject({ key: 'restore_button', expected: false });
  });

  it('lets a bare platform in a rule cover all of its profiles', () => {
    const s = spec(); // restore_button: may_be_absent on [web]
    const o = obs({ 'web:iphone-webkit': { restore_button: v('presence', null) } });
    expect(computeParity({ spec: s, platforms: P, observations: o, stepStatus: allDone })[0]!.expected).toBe(true);
  });

  it('same_currency_and_tier allows a different amount but not a different currency or period', () => {
    const tier = (raw: string) => computeParity({ spec: spec(), platforms: P, observations: obs({ 'web:pixel-chrome': { monthly_price: v('price', raw) } }), stepStatus: allDone })[0]!;
    expect(tier('$5.49 / month')).toMatchObject({ expected: true, rule: 'same_currency_and_tier' });
    expect(tier('€4.99 / month').expected).toBe(false);
    expect(tier('$4.99 / year').expected).toBe(false);
  });

  it('treats a missing price on one platform as a real difference when no rule allows it', () => {
    const o = obs({ 'web:iphone-webkit': { monthly_price: v('price', null) } });
    const d = computeParity({ spec: spec(), platforms: P, observations: o, stepStatus: allDone })[0]!;
    expect(d).toMatchObject({ kind: 'missing', expected: false });
    expect(d.explanation).toContain('web:iphone-webkit: absent');
  });

  it('may_differ, case- and whitespace-insensitive rules', () => {
    const s = spec();
    s.parity!.expected_differences = [{ key: 'trial_text', rule: 'case_insensitive', reason: 'r' }];
    const caseOnly = obs({ 'web:pixel-chrome': { trial_text: v('text', '7-DAY FREE TRIAL') } });
    expect(computeParity({ spec: s, platforms: P, observations: caseOnly, stepStatus: allDone })[0]!.expected).toBe(true);
    s.parity!.expected_differences = [{ key: 'trial_text', rule: 'may_differ', reason: 'r' }];
    const other = obs({ 'web:pixel-chrome': { trial_text: v('text', 'Tap to start') } });
    expect(computeParity({ spec: s, platforms: P, observations: other, stepStatus: allDone })[0]!.expected).toBe(true);
  });

  it('compares step outcomes when status is in parity.compare', () => {
    const status = { ...allDone, 'web:iphone-webkit': { 'open-paywall': 'done', 'read-plans': 'done', purchase: 'blocked' } };
    const diffs = computeParity({ spec: spec(), platforms: P, observations: obs(), stepStatus: status });
    expect(diffs).toEqual([
      expect.objectContaining({ key: 'status:purchase', stepId: 'purchase', kind: 'status', expected: false, explanation: 'Step `purchase` outcome differs — web:desktop-chrome, web:pixel-chrome: "done"; web:iphone-webkit: "blocked".' }),
    ]);
  });

  it('marks keys never observed (step not reached) separately from absent elements', () => {
    const o = obs();
    delete (o['web:iphone-webkit'] as Record<string, unknown>).trial_text;
    const d = computeParity({ spec: spec(), platforms: P, observations: o, stepStatus: allDone })[0]!;
    expect(d.explanation).toContain('web:iphone-webkit: not observed');
    expect(d.valuesByPlatform['web:iphone-webkit']).toBeNull();
  });

  it('needs at least two platforms and a parity block', () => {
    expect(computeParity({ spec: spec(), platforms: ['web'], observations: obs(), stepStatus: allDone })).toEqual([]);
    const s = spec();
    delete s.parity;
    expect(computeParity({ spec: s, platforms: P, observations: obs({ 'web:iphone-webkit': { trial_text: v('text', 'x') } }), stepStatus: allDone })).toEqual([]);
  });
});

describe('platforms that cannot observe', () => {
  it('leaves a platform without any observation out of value diffs but keeps its step outcomes', () => {
    const o = { ...obs({ 'web:iphone-webkit': { trial_text: v('text', 'Invalid Date') } }), ios: {} };
    const status = { ...allDone, ios: { 'open-paywall': 'done', 'read-plans': 'done', purchase: 'blocked' } };
    const diffs = computeParity({ spec: spec(), platforms: [...P, 'ios'], observations: o, stepStatus: status });
    expect(diffs.map((d) => d.key)).toEqual(['trial_text', 'status:purchase']);
    expect(Object.keys(diffs[0]!.valuesByPlatform)).toEqual(P);
    expect(Object.keys(diffs[1]!.valuesByPlatform)).toEqual([...P, 'ios']);
  });
});
