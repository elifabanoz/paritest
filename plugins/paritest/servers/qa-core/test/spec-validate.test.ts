import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { validateSpecYaml } from '../src/spec/validate.js';
import { fixture } from './helpers.js';

const base = () => parse(fixture('paywall-monthly.yaml')) as Record<string, any>;
const validate = (spec: unknown) => validateSpecYaml(stringify(spec));
const messages = (r: ReturnType<typeof validateSpecYaml>) => r.errors.map((e) => `${e.path} ${e.message}`);

describe('spec_validate', () => {
  it('accepts the architecture example spec', () => {
    const r = validateSpecYaml(fixture('paywall-monthly.yaml'));
    expect(r.errors).toEqual([]);
    expect(r.valid).toBe(true);
    expect(r.spec?.id).toBe('paywall-monthly-purchase');
    expect(r.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.warnings).toEqual([]);
  });

  it('produces the same hash regardless of formatting and key order', () => {
    const a = validateSpecYaml(fixture('paywall-monthly.yaml'));
    const reordered = Object.fromEntries(Object.entries(base()).reverse());
    const b = validate(reordered);
    expect(b.valid).toBe(true);
    expect(b.hash).toBe(a.hash);
  });

  it('reports YAML syntax errors with a position', () => {
    const r = validateSpecYaml('id: x\nsteps: [\n  - id: a\n');
    expect(r.valid).toBe(false);
    expect(r.errors[0]?.message).toMatch(/^YAML:/);
    expect(r.errors[0]?.line).toBeTypeOf('number');
  });

  it('rejects duplicate YAML keys', () => {
    const r = validateSpecYaml('id: a\nid: b\ntitle: t\nversion: 1\nplatforms: [web]\nsteps: [{id: s, intent: i}]\n');
    expect(r.valid).toBe(false);
    expect(r.errors[0]?.message).toMatch(/YAML/);
  });

  it('rejects a non-mapping document', () => {
    expect(validateSpecYaml('- just\n- a list\n').valid).toBe(false);
  });

  it('reports schema violations with JSON pointers', () => {
    const spec = base();
    delete spec.steps[0].intent;
    spec.steps[1].bogus = true;
    spec.platforms = ['web', 'windows-phone'];
    const r = validate(spec);
    expect(r.valid).toBe(false);
    const m = messages(r);
    expect(m).toContain('/steps/0 missing required property "intent"');
    expect(m).toContain('/steps/1 unknown property "bogus"');
    expect(m.some((x) => x.startsWith('/platforms/1 '))).toBe(true);
  });

  it('accepts platform profiles', () => {
    const spec = base();
    spec.platforms = ['web:desktop-chrome', 'web:iphone-webkit', 'android'];
    spec.parity.expected_differences[1].platforms = ['web:desktop-chrome'];
    spec.steps[2].platform_overrides = { web: { note: 'covers every web profile' } };
    expect(validate(spec).errors).toEqual([]);
  });

  it('requires exactly one condition per expectation', () => {
    const spec = base();
    spec.steps[0].expect = [{ visible: { testId: 'a' }, hidden: { testId: 'b' } }];
    expect(validate(spec).valid).toBe(false);
    spec.steps[0].expect = [{ timeout_ms: 100 }];
    expect(validate(spec).valid).toBe(false);
  });

  describe('semantic checks', () => {
    it('rejects duplicate step ids', () => {
      const spec = base();
      spec.steps[2].id = 'open-paywall';
      expect(messages(validate(spec))).toContain('/steps/2/id duplicate step id "open-paywall" (also used by /steps/0)');
    });

    it('rejects duplicate assertion ids and unknown evidence_from steps', () => {
      const spec = base();
      spec.assertions.push({ id: 'entitlement-active', check: 'again', evidence_from: ['nope'] });
      const m = messages(validate(spec));
      expect(m).toContain('/assertions/1/id duplicate assertion id "entitlement-active"');
      expect(m).toContain('/assertions/1/evidence_from/0 unknown step id "nope"');
    });

    it('rejects parity keys that are not observed', () => {
      const spec = base();
      spec.parity.compare.push('plan_order');
      expect(messages(validate(spec))).toContain('/parity/compare/4 "plan_order" is neither an observe key nor "status"');
    });

    it('rejects expected differences for keys not compared', () => {
      const spec = base();
      spec.parity.compare = ['monthly_price', 'trial_text', 'status'];
      expect(messages(validate(spec))).toContain('/parity/expected_differences/1/key "restore_button" is not listed in parity.compare');
    });

    it('rejects the same observe key in two steps and the reserved status key', () => {
      const spec = base();
      spec.steps[0].observe = { monthly_price: { testId: 'x', type: 'price' }, status: { testId: 'y', type: 'text' } };
      const m = messages(validate(spec));
      expect(m.some((x) => x.includes('already observed in step "open-paywall"'))).toBe(true);
      expect(m.some((x) => x.includes('"status" is a reserved parity key'))).toBe(true);
    });

    it('rejects overrides and expected differences for undeclared platforms', () => {
      const spec = base();
      spec.platforms = ['web', 'android'];
      const m = messages(validate(spec));
      expect(m).toContain('/steps/2/platform_overrides/ios override for "ios", which matches none of the spec platforms [web, android]');
    });

    it('rejects invalid regular expressions', () => {
      const spec = base();
      spec.steps[0].expect.push({ url: { matches: '([' } });
      expect(messages(validate(spec)).some((x) => x.startsWith('/steps/0/expect/1/url/matches invalid regular expression'))).toBe(true);
    });

    it('warns about observe keys not used in parity', () => {
      const spec = base();
      spec.parity.compare = ['monthly_price', 'status'];
      spec.parity.expected_differences = [spec.parity.expected_differences[0]];
      const r = validate(spec);
      expect(r.valid).toBe(true);
      expect(r.warnings.map((w) => w.message)).toEqual([
        'observe key "trial_text" is not used in parity.compare',
        'observe key "restore_button" is not used in parity.compare',
      ]);
    });
  });
});

describe('parity platform warning', () => {
  it('warns only for a single platform profile, not for a bare platform that covers several', () => {
    const s = base();
    s.platforms = ['web'];
    s.parity.expected_differences = [s.parity.expected_differences[0]];
    for (const step of s.steps) delete step.platform_overrides;
    expect(validate(s).warnings).toEqual([]);
    s.platforms = ['web:iphone-webkit'];
    expect(validate(s).warnings.map((w) => w.message)).toEqual(['parity is defined but the spec targets a single platform profile']);
  });
});
