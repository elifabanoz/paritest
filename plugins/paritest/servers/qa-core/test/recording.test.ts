import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify, parse } from 'yaml';
import type { Context } from '../src/context.js';
import { attachEvidence, recordObservation, recordStep } from '../src/tools/record.js';
import { renderReport } from '../src/tools/report.js';
import { createRun, finishRun, runStatus } from '../src/tools/run.js';
import { loadSpec, readSpecFile, saveSpec } from '../src/spec/store.js';
import { fixture, testContext } from './helpers.js';

let ctx: Context;
let dir: string;
let cleanup: () => void;
const SPEC = 'paywall-monthly-purchase';

beforeEach(() => {
  ({ ctx, dir, cleanup } = testContext());
});
afterEach(() => cleanup());

function newRun(platforms = ['web', 'android']) {
  saveSpec(ctx, fixture('paywall-monthly.yaml'));
  return createRun(ctx, { specIds: [SPEC], platforms, mode: 'agentic' }).runId;
}

describe('spec_save / spec_get', () => {
  it('creates, then reports identical content as unchanged', () => {
    const a = saveSpec(ctx, fixture('paywall-monthly.yaml'));
    expect(a).toMatchObject({ status: 'created', specId: SPEC, version: 1 });
    const b = saveSpec(ctx, fixture('paywall-monthly.yaml'));
    expect(b.status).toBe('unchanged');
    expect(loadSpec(ctx, SPEC).spec.steps).toHaveLength(3);
  });

  it('requires a version bump for changed content and keeps history', () => {
    saveSpec(ctx, fixture('paywall-monthly.yaml'));
    const changed = parse(fixture('paywall-monthly.yaml'));
    changed.title = 'Monthly purchase (renamed)';
    expect(() => saveSpec(ctx, stringify(changed))).toThrow(/bump version to 2/);
    changed.version = 2;
    expect(saveSpec(ctx, stringify(changed))).toMatchObject({ status: 'updated', version: 2 });
    expect(ctx.repos().specs.versions(SPEC).map((v) => v.version)).toEqual([1, 2]);
  });

  it('refuses invalid specs with the validation errors', () => {
    expect(() => saveSpec(ctx, 'id: x\n')).toThrow(/spec is invalid/);
  });

  it('reads spec files only from inside the project', () => {
    writeFileSync(path.join(dir, 'login.yaml'), fixture('paywall-monthly.yaml'));
    expect(readSpecFile(ctx, 'login.yaml')).toContain(SPEC);
    expect(() => readSpecFile(ctx, path.join(dir, '..', 'outside.yaml'))).toThrow(/not found|outside/);
    expect(() => readSpecFile(ctx, '../../../../etc/hosts')).toThrow(/not found|outside/);
  });
});

describe('evidence_attach', () => {
  it('stores inline text in the run folder with a sha256', () => {
    const runId = newRun();
    const ev = attachEvidence(ctx, { runId, specId: SPEC, platform: 'web', stepId: 'open-paywall', kind: 'a11y_tree', text: '- button "Go Premium"', extension: 'yml', meta: { phase: 'before' } });
    expect(ev.id).toMatch(/^ev_[0-9a-f]{12}$/);
    expect(ev.path).toBe(`evidence/${ev.id}.yml`);
    const file = path.join(dir, '.paritest', 'runs', runId, ev.path);
    expect(readFileSync(file, 'utf8')).toBe('- button "Go Premium"');
    expect(ev.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ctx.repos().evidence.get(ev.id)?.meta).toEqual({ phase: 'before' });
  });

  it('copies a project file and rejects files outside the project', () => {
    const runId = newRun();
    writeFileSync(path.join(dir, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const ev = attachEvidence(ctx, { runId, specId: SPEC, platform: 'web', kind: 'screenshot', path: 'shot.png' });
    expect(ev.path).toBe(`evidence/${ev.id}.png`);
    expect(() => attachEvidence(ctx, { runId, specId: SPEC, platform: 'web', kind: 'screenshot', path: path.resolve(dir, '..') })).toThrow(/outside/);
  });

  it('rejects unknown targets and steps', () => {
    const runId = newRun(['web']);
    expect(() => attachEvidence(ctx, { runId, specId: SPEC, platform: 'ios', kind: 'console', text: 'x' })).toThrow(/has no target/);
    expect(() => attachEvidence(ctx, { runId, specId: SPEC, platform: 'web', stepId: 'nope', kind: 'console', text: 'x' })).toThrow(/has no step "nope"/);
    expect(() => attachEvidence(ctx, { runId, specId: SPEC, platform: 'web', kind: 'console' })).toThrow(/exactly one/);
  });
});

describe('step_record', () => {
  const ev = (runId: string, platform = 'web') => attachEvidence(ctx, { runId, specId: SPEC, platform, kind: 'screenshot', text: 'img' }).id;

  it('requires evidence for done steps and evidence from the same target', () => {
    const runId = newRun();
    expect(() => recordStep(ctx, { runId, specId: SPEC, platform: 'web', stepId: 'open-paywall', status: 'done', evidenceIds: [] })).toThrow(/at least one evidence/);
    const androidEv = ev(runId, 'android');
    expect(() => recordStep(ctx, { runId, specId: SPEC, platform: 'web', stepId: 'open-paywall', status: 'done', evidenceIds: [androidEv] })).toThrow(/does not belong/);
  });

  it('numbers attempts and derives target and run status', () => {
    const runId = newRun();
    const t = { runId, specId: SPEC, platform: 'web' };
    const r1 = recordStep(ctx, { ...t, stepId: 'open-paywall', status: 'error', evidenceIds: [], note: 'timeout' });
    expect(r1.step.attempt).toBe(1);
    expect(r1.targetStatus).toBe('error'); // on_fail defaults to stop
    expect(ctx.repos().runs.get(runId)?.status).toBe('running');
    const r2 = recordStep(ctx, { ...t, stepId: 'open-paywall', status: 'done', evidenceIds: [ev(runId)] });
    expect(r2.step.attempt).toBe(2);
    expect(r2.targetStatus).toBe('running');
    recordStep(ctx, { ...t, stepId: 'read-plans', status: 'done', evidenceIds: [ev(runId)] });
    const last = recordStep(ctx, { ...t, stepId: 'purchase', status: 'done', evidenceIds: [ev(runId)] });
    expect(last.targetStatus).toBe('completed');
  });

  it('marks a target blocked when a stop step is blocked', () => {
    const runId = newRun();
    const r = recordStep(ctx, { runId, specId: SPEC, platform: 'android', stepId: 'purchase', status: 'blocked', evidenceIds: [], note: 'no license tester' });
    expect(r.targetStatus).toBe('blocked');
  });
});

describe('observe', () => {
  it('normalizes per the spec observation type and rejects unknown keys', () => {
    const runId = newRun();
    const t = { runId, specId: SPEC, platform: 'web', stepId: 'read-plans' };
    expect(recordObservation(ctx, { ...t, key: 'monthly_price', rawValue: '$4.99 / month' })).toMatchObject({ normalizedValue: 'USD 4.99 /month', type: 'price' });
    expect(recordObservation(ctx, { ...t, key: 'restore_button', rawValue: null }).normalizedValue).toBe('absent');
    expect(() => recordObservation(ctx, { ...t, key: 'yearly_price', rawValue: '1' })).toThrow(/does not observe "yearly_price"/);
    // Re-observing replaces the value.
    recordObservation(ctx, { ...t, key: 'monthly_price', rawValue: '$5.99 / month' });
    expect(ctx.repos().observations.forTarget({ runId, specId: SPEC, platform: 'web' }).find((o) => o.key === 'monthly_price')?.normalizedValue).toBe('USD 5.99 /month');
  });
});

describe('run_status / run_finish / report_render', () => {
  it('summarizes, finishes, freezes the run and renders a markdown report', async () => {
    const runId = newRun();
    const web = { runId, specId: SPEC, platform: 'web' };
    const shot = attachEvidence(ctx, { ...web, stepId: 'open-paywall', kind: 'screenshot', text: 'img' });
    recordStep(ctx, { ...web, stepId: 'open-paywall', status: 'done', evidenceIds: [shot.id] });
    recordObservation(ctx, { ...web, stepId: 'read-plans', key: 'monthly_price', rawValue: '$4.99 / month' });
    recordObservation(ctx, { runId, specId: SPEC, platform: 'android', stepId: 'read-plans', key: 'monthly_price', rawValue: 'US$4,99/month' });
    recordObservation(ctx, { ...web, stepId: 'read-plans', key: 'trial_text', rawValue: '7-day free trial' });
    recordObservation(ctx, { runId, specId: SPEC, platform: 'android', stepId: 'read-plans', key: 'trial_text', rawValue: '3-day free trial' });

    const status = runStatus(ctx, runId);
    expect(status.status).toBe('running');
    expect(status.targets.find((t) => t.platform === 'web')).toMatchObject({ status: 'running', steps: { done: 1 }, stepsTotal: 3, evidence: 1, observations: 2 });

    const fin = await finishRun(ctx, runId);
    expect(fin.status).toBe('finished');
    expect(fin.incompleteTargets).toEqual([`${SPEC}@android`, `${SPEC}@web`]);
    expect(() => recordStep(ctx, { ...web, stepId: 'read-plans', status: 'skipped', evidenceIds: [] })).toThrow(/finished/);

    const rep = renderReport(ctx, runId, 'md');
    expect(existsSync(rep.path)).toBe(true);
    const md = readFileSync(rep.path, 'utf8');
    expect(md).toContain(`# paritest report — \`${runId}\``);
    expect(md).toContain(`[screenshot](evidence/${shot.id}.txt)`);
    expect(md).toMatch(/\| `monthly_price` \| \$4\.99 \/ month<br><sub>USD 4\.99 \/month<\/sub> \| US\$4,99\/month<br><sub>USD 4\.99 \/month<\/sub> \| yes \|/);
    expect(md).toMatch(/\| `trial_text` .* \| \*\*no\*\* \|/);
    expect(md).toContain('| `purchase` | Select the monthly plan and complete the purchase | not run |');
    expect(rep.summary).toContain(`${SPEC}@web: running (1/3 steps done, 1 evidence)`);
  });
});

describe('bundled demo specs', () => {
  it('can be read from the plugin demo folder but nowhere else in the plugin', async () => {
    const { createContext } = await import('../src/context.js');
    const pluginRoot = path.join(import.meta.dirname, '..', '..', '..');
    const c = createContext({ projectDir: dir, pluginRoot, log: () => {} });
    expect(readSpecFile(c, path.join(pluginRoot, 'demo', 'specs', 'paywall.yaml'))).toContain('id: paywall-parity');
    expect(() => readSpecFile(c, path.join(pluginRoot, '.mcp.json'))).toThrow(/outside the allowed folders/);
    c.close();
  });
});
