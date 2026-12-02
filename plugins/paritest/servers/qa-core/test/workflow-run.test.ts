// Runs workflows/run.js against stubbed agent()/phase()/log() to check the orchestration logic.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const workflowSource = (name: string) => readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'workflows', name), 'utf8');
const source = workflowSource('run.js');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => (...args: unknown[]) => Promise<unknown>;

interface Call {
  prompt: string;
  opts: { agentType?: string; label?: string; phase?: string; schema?: unknown };
}

type AgentImpl = (prompt: string, opts: Call['opts']) => Promise<unknown>;

async function runWorkflow(args: unknown, impl: AgentImpl, script = source) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const phases: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const agent = async (prompt: string, opts: Call['opts'] = {}) => {
    calls.push({ prompt, opts });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      return await impl(prompt, opts);
    } finally {
      inFlight--;
    }
  };
  // Same constraints as the workflow runtime: no Date.now / Math.random.
  const body = `const Date = { now() { throw new Error('Date.now is not allowed') } }; const Math = Object.assign(Object.create(globalThis.Math), { random() { throw new Error('Math.random is not allowed') } });\n${script.replace(/^export const meta/m, 'const meta')}`;
  const parallel = async (thunks: (() => Promise<unknown>)[]) => Promise.all(thunks.map((t) => t().catch(() => null)));
  const pipeline = async (items: unknown[], ...stages: ((v: unknown, item: unknown, i: number) => Promise<unknown>)[]) =>
    Promise.all(items.map(async (item, i) => {
      let v: unknown = item;
      for (const st of stages) {
        try { v = await st(v, item, i); } catch { return null; }
      }
      return v;
    }));
  const fn = new AsyncFunction('agent', 'phase', 'log', 'args', 'parallel', 'pipeline', body);
  const result = (await fn(agent, (p: string) => phases.push(p), (m: string) => logs.push(m), args, parallel, pipeline)) as Record<string, unknown>;
  return { result, calls, logs, phases, maxInFlight };
}

const leases = (n: number) => Array.from({ length: n }, (_, i) => ({ leaseId: `ls_${i}`, specId: 'login', platform: ['web:desktop-chrome', 'web:iphone-webkit', 'web:pixel-chrome', 'web'][i % 4]! }));

function happy(n: number, runner: (prompt: string) => Promise<unknown> = async () => ({ status: 'completed', stepsRecorded: 5, blockers: [] })): AgentImpl {
  return async (prompt, opts) => {
    if (opts.label === 'setup') return { runId: 'run_1', leases: leases(n), skipped: [] };
    if (opts.label === 'report') return { reportPath: '/p/report.md', summary: ['login@web: completed'] };
    if (opts.agentType === 'paritest:oracle') return { verdicts: [{ assertionId: 'logged-in', verdict: 'pass', confidence: 0.9 }] };
    if (opts.agentType === 'paritest:parity-analyst') return { realDiffs: [{ diffId: 'df_1', key: 'trial_end', note: 'Invalid Date on WebKit' }], expectedDiffs: [] };
    if (opts.agentType === 'paritest:triage') return { findings: [{ findingId: 'fd_1', category: 'product_bug', severity: 'high', title: 't' }] };
    await new Promise((r) => setTimeout(r, 10));
    return runner(prompt);
  };
}

describe('workflows/run.js', () => {
  it('sets up, runs one web runner per lease, then finishes and reports', async () => {
    const { result, calls, phases } = await runWorkflow({ specs: ['examples/specs/login.yaml'], platforms: ['web:desktop-chrome', 'web:iphone-webkit', 'web:pixel-chrome'], baseUrl: 'http://localhost:8081' }, happy(3));
    expect(phases).toEqual(['Setup', 'Execute', 'Parity', 'Triage', 'Report']);
    const types = calls.map((c) => c.opts.agentType);
    expect(types[0]).toBe('paritest:coordinator');
    expect(types.filter((t) => t === 'paritest:runners:web')).toHaveLength(3);
    expect(types.filter((t) => t === 'paritest:oracle')).toHaveLength(3);
    expect(types.slice(-3)).toEqual(['paritest:parity-analyst', 'paritest:triage', 'paritest:coordinator']);
    expect(calls.find((c) => c.opts.agentType === 'paritest:triage')!.prompt).toContain('"kind":"diff"');
    expect(calls.at(-1)!.prompt).toContain('Export LLM-free replays for these completed targets');
    // The oracle gets ids only, never what the runner reported.
    const oracle = calls.find((c) => c.opts.agentType === 'paritest:oracle')!;
    expect(oracle.prompt).toMatch(/^runId=run_1 specId=login platform=web:[a-z-]+. Judge every assertion/);
    expect(oracle.prompt).not.toMatch(/completed|stepsRecorded|blocker/);
    expect(oracle.opts.phase).toBe('Verify');
    expect(calls[0]!.prompt).toContain('"examples/specs/login.yaml"');
    expect(calls[1]!.prompt).toBe('runId=run_1 specId=login platform=web:desktop-chrome leaseId=ls_0 baseUrl=http://localhost:8081. Execute the spec through driver_call and record everything in qa-core.');
    expect(calls.at(-1)!.prompt).toContain('["ls_0","ls_1","ls_2"]');
    expect(calls.every((c) => c.opts.schema)).toBe(true);
    expect(result).toMatchObject({ runId: 'run_1', reportPath: '/p/report.md', error: null });
    expect((result.runners as { verdicts: unknown[] }[]).every((r) => r.verdicts.length === 1)).toBe(true);
    expect(result.parity).toEqual([{ specId: 'login', realDiffs: [{ diffId: 'df_1', key: 'trial_end', note: 'Invalid Date on WebKit' }], expectedDiffs: [] }]);
  });

  it('never runs more than maxParallel targets (runner + oracle) at once', async () => {
    const { maxInFlight, calls } = await runWorkflow({ specs: ['a'], platforms: ['web'], baseUrl: 'http://localhost', maxParallel: 2 }, happy(7));
    expect(calls.filter((c) => c.opts.agentType === 'paritest:runners:web')).toHaveLength(7);
    expect(maxInFlight).toBe(2);
  });

  it("takes run_create's memory-based parallelism, logs it, and lets args.maxParallel override it", async () => {
    const base = happy(6);
    const withParallel = (parallel: unknown): AgentImpl => async (prompt, opts) =>
      opts.label === 'setup' ? { runId: 'run_1', leases: leases(6), skipped: [], parallel } : base(prompt, opts);
    const six = await runWorkflow({ specs: ['a'], baseUrl: 'http://localhost' }, withParallel({ max: 6, freeMemoryGb: 9.4, reason: '9.4 GB free memory >= 3.2 GB that 6 browsers need' }));
    expect(six.maxInFlight).toBe(6);
    expect(six.logs).toContain('parallel: 6 targets at once (9.4 GB free memory >= 3.2 GB that 6 browsers need)');
    expect(six.calls[0]!.prompt).toContain('parallel (the parallel object run_create returned, unchanged)');
    const four = await runWorkflow({ specs: ['a'], baseUrl: 'http://localhost' }, withParallel({ max: 4, reason: 'only 2.1 GB free memory, under the 3.2 GB that 6 browsers need' }));
    expect(four.maxInFlight).toBe(4);
    expect(four.logs).toContain('parallel: 4 targets at once (only 2.1 GB free memory, under the 3.2 GB that 6 browsers need)');
    const none = await runWorkflow({ specs: ['a'], baseUrl: 'http://localhost' }, withParallel(undefined));
    expect(none.maxInFlight).toBe(4);
    const arg = await runWorkflow({ specs: ['a'], baseUrl: 'http://localhost', maxParallel: 3 }, withParallel({ max: 6, reason: 'x' }));
    expect(arg.maxInFlight).toBe(3);
    expect(arg.logs).toContain('parallel: 3 targets at once (set by args.maxParallel)');
  });

  it('skips parity for a spec that ran on a single platform', async () => {
    const { calls, phases } = await runWorkflow({ specs: ['a'], baseUrl: 'http://localhost' }, happy(1));
    expect(calls.some((c) => c.opts.agentType === 'paritest:parity-analyst')).toBe(false);
    expect(phases).toEqual(['Setup', 'Execute', 'Report']);
  });

  it('still releases and reports when a runner dies or throws', async () => {
    let n = 0;
    const { result, calls } = await runWorkflow(
      { specs: ['a'], baseUrl: 'http://localhost' },
      happy(3, async () => {
        n++;
        if (n === 1) return null; // agent skipped / died
        if (n === 2) throw new Error('boom');
        return { status: 'completed', stepsRecorded: 2 };
      }),
    );
    expect(calls.at(-1)!.opts.label).toBe('report');
    expect(result.reportPath).toBe('/p/report.md');
    expect(String(result.error)).toContain('boom');
  });

  it('marks a runner that returned nothing as an error', async () => {
    const { result } = await runWorkflow({ specs: ['a'], baseUrl: 'http://localhost' }, happy(1, async () => null));
    expect(result.runners).toEqual([{ specId: 'login', platform: 'web:desktop-chrome', status: 'error', stepsRecorded: 0, blockers: ['runner agent did not return'], verdicts: [{ assertionId: 'logged-in', verdict: 'pass', confidence: 0.9 }] }]);
  });

  it('stops before executing when setup fails, and rejects bad args', async () => {
    const failing: AgentImpl = async (_p, opts) => (opts.label === 'setup' ? { error: 'spec is invalid' } : {});
    const r = await runWorkflow({ specs: ['a'], baseUrl: 'http://localhost' }, failing);
    expect(r.result).toEqual({ error: 'spec is invalid', runId: null });
    expect(r.calls).toHaveLength(1);
    expect((await runWorkflow({ specs: [] }, failing)).result.error).toMatch(/args must be/);
    expect((await runWorkflow({ specs: ['a'], baseUrl: 'x', platforms: ['android'] }, failing)).result.error).toMatch(/appIds/);
  });

  it('runs the other profiles when one cannot start, and triages the one that did not', async () => {
    const reason = 'chromium is not installed and could not be downloaded (connect ETIMEDOUT)';
    const base = happy(2);
    const impl: AgentImpl = async (prompt, opts) =>
      opts.label === 'setup' ? { runId: 'run_1', leases: leases(2), skipped: [], unavailable: [{ specId: 'login', platform: 'web:pixel-chrome', reason }] } : base(prompt, opts);
    const { result, calls, logs } = await runWorkflow({ specs: ['a'], platforms: ['web:desktop-chrome', 'web:iphone-webkit', 'web:pixel-chrome'], baseUrl: 'http://localhost' }, impl);
    expect(calls[0]!.prompt).toContain('try it once more');
    expect(calls.filter((c) => c.opts.agentType === 'paritest:runners:web')).toHaveLength(2);
    expect(result.unavailable).toEqual([{ specId: 'login', platform: 'web:pixel-chrome', reason }]);
    expect(result.reportPath).toBe('/p/report.md');
    expect(logs.some((l) => l.includes('web:pixel-chrome') && l.includes('ETIMEDOUT'))).toBe(true);
    const triage = calls.find((c) => c.opts.agentType === 'paritest:triage')!;
    expect(triage.prompt).toContain('"platform":"web:pixel-chrome","status":"not started"');
  });

  it('finishes the run and reports why when no target could start', async () => {
    const impl: AgentImpl = async (_p, opts) =>
      opts.label === 'setup' ? { runId: 'run_1', leases: [], unavailable: [{ specId: 'login', platform: 'web', reason: 'chrome not found' }] } : { reportPath: '/p/r.html', summary: [] };
    const { result, calls } = await runWorkflow({ specs: ['a'], baseUrl: 'http://localhost' }, impl);
    expect(result.error).toBe('no target could be started: login@web: chrome not found');
    expect(calls.map((c) => c.opts.label)).toEqual(['setup', 'report']);
    expect(calls[1]!.prompt).toContain('Finish task. runId=run_1');
  });
});

describe('workflows/run.js with Android', () => {
  it('runs Android targets that share one device in sequence, in parallel with web, with the app id', async () => {
    const leases = [
      { leaseId: 'ls_w1', specId: 'login', platform: 'web:desktop-chrome' },
      { leaseId: 'ls_w2', specId: 'paywall', platform: 'web:desktop-chrome' },
      { leaseId: 'ls_a', specId: 'login', platform: 'android' },
      { leaseId: 'ls_a', specId: 'paywall', platform: 'android' },
    ];
    const order: string[] = [];
    let androidBusy = false;
    let overlap = false;
    const impl: AgentImpl = async (prompt, opts) => {
      if (opts.label === 'setup') return { runId: 'run_1', leases, skipped: [] };
      if (opts.label === 'report') return { reportPath: '/p/report.html', summary: [] };
      if (opts.agentType === 'paritest:oracle') return { verdicts: [] };
      if (opts.agentType === 'paritest:parity-analyst') return { realDiffs: [], expectedDiffs: [] };
      if (opts.agentType === 'paritest:runners:android') {
        if (androidBusy) overlap = true;
        androidBusy = true;
        order.push(opts.label!);
        await new Promise((r) => setTimeout(r, 20));
        androidBusy = false;
      } else {
        await new Promise((r) => setTimeout(r, 5));
      }
      return { status: 'completed', stepsRecorded: 3 };
    };
    const { calls, result } = await runWorkflow({ specs: ['login', 'paywall'], platforms: ['web:desktop-chrome', 'android'], baseUrl: 'http://localhost:8099', appIds: { android: 'com.paritest.demo' } }, impl);
    expect(overlap).toBe(false);
    expect(order).toEqual(['android:login', 'android:paywall']);
    const androidCall = calls.find((c) => c.opts.agentType === 'paritest:runners:android')!;
    expect(androidCall.prompt).toBe('runId=run_1 specId=login platform=android leaseId=ls_a appId=com.paritest.demo. Execute the spec through driver_call and record everything in qa-core.');
    expect(calls.find((c) => c.opts.agentType === 'paritest:runners:web')!.prompt).toContain('baseUrl=http://localhost:8099.');
    expect(calls[0]!.prompt).toContain('for android, ONE lease');
    expect(calls.at(-1)!.prompt).toContain('["ls_w1","ls_w2","ls_a"]');
    expect((result.runners as unknown[]).length).toBe(4);
    expect(calls.filter((c) => c.opts.agentType === 'paritest:parity-analyst')).toHaveLength(2);
  });

  it('needs the Android app id, and does not need a base URL for Android-only runs', async () => {
    const never: AgentImpl = async () => ({});
    expect((await runWorkflow({ specs: ['a'], platforms: ['android'] }, never)).result.error).toMatch(/appIds/);
    const ok = await runWorkflow({ specs: ['a'], platforms: ['android'], appIds: { android: 'com.x' } }, async (_p, opts) =>
      opts.label === 'setup' ? { error: 'stop here' } : {});
    expect(ok.result.error).toBe('stop here');
    expect((await runWorkflow({ specs: ['a'], platforms: ['ios'], baseUrl: 'x' }, never)).result.error).toMatch(/iOS is imported from CI/);
  });
});

describe('workflows/regress.js', () => {
  const regress = workflowSource('regress.js');
  const replayResult = (targets: unknown[]) => ({ targets });

  it('uses no LLM beyond the coordinator when every replay passes', async () => {
    const impl: AgentImpl = async (prompt, opts) => {
      if (opts.label === 'setup') return { runId: 'run_r', leases: [] };
      if (opts.label === 'report') return { reportPath: '/p/report.html', summary: [] };
      if (opts.label?.startsWith('replay ')) return replayResult([{ specId: 'login', outcome: 'passed', flaky: false, attempts: 1 }]);
      throw new Error(`unexpected agent ${opts.agentType}`);
    };
    const { calls, phases, result } = await runWorkflow({ specs: ['login'], platforms: ['web:desktop-chrome', 'web:iphone-webkit'], baseUrl: 'http://localhost:8099' }, impl, regress);
    expect(phases).toEqual(['Setup', 'Replay', 'Report']);
    expect(new Set(calls.map((c) => c.opts.agentType))).toEqual(new Set(['paritest:coordinator']));
    expect(calls.find((c) => c.opts.label === 'replay web:iphone-webkit')!.prompt).toContain('replay_run with { runId: "run_r", platform: "web:iphone-webkit", baseUrl: "http://localhost:8099" }');
    expect(result.llmAgents).toEqual({ triage: 0 });
  });

  it('triages only failed and flaky targets, one agent per spec, and passes the Android device', async () => {
    const impl: AgentImpl = async (prompt, opts) => {
      if (opts.label === 'setup') return { runId: 'run_r', leases: [] };
      if (opts.label === 'report') return { reportPath: '/p/report.html', summary: [] };
      if (opts.label === 'replay android') {
        expect(prompt).toContain('deviceId: "emulator-5554"');
        return replayResult([{ specId: 'restore-purchases', outcome: 'passed', flaky: true, attempts: 2, failedStep: 'restore' }]);
      }
      if (opts.label?.startsWith('replay ')) return replayResult([
        { specId: 'login', outcome: 'passed', flaky: false, attempts: 1 },
        { specId: 'restore-purchases', outcome: 'failed', flaky: false, attempts: 2, failedStep: 'restore', error: 'Timed out' },
      ]);
      if (opts.agentType === 'paritest:triage') return { findings: [{ findingId: 'fd_1', category: 'flaky', severity: 'medium', title: 'restore is flaky' }] };
      throw new Error(`unexpected agent ${opts.agentType}`);
    };
    const { calls, phases, result } = await runWorkflow({ specs: ['login', 'restore-purchases'], platforms: ['web:desktop-chrome', 'android'], deviceIds: { android: 'emulator-5554' } }, impl, regress);
    expect(phases).toEqual(['Setup', 'Replay', 'Triage', 'Report']);
    const triage = calls.filter((c) => c.opts.agentType === 'paritest:triage');
    expect(triage).toHaveLength(1);
    expect(triage[0]!.prompt).toContain('specId=restore-purchases');
    expect(triage[0]!.prompt).toContain('"flaky":true');
    expect(triage[0]!.prompt).not.toContain('"specId":"login"');
    expect(result.llmAgents).toEqual({ triage: 1 });
  });

  it('rejects iOS and empty specs', async () => {
    const never: AgentImpl = async () => ({});
    expect((await runWorkflow({ specs: [] }, never, regress)).result.error).toMatch(/args must be/);
    expect((await runWorkflow({ specs: ['a'], platforms: ['ios'] }, never, regress)).result.error).toMatch(/not: ios/);
  });
});

describe('workflows/run.js planning', () => {
  it('asks the planner for specs when only a feature is given', async () => {
    const impl: AgentImpl = async (prompt, opts) => {
      if (opts.label === 'plan') return { specIds: ['signup-new-user'], unresolvedTargets: ['submit: no testID on the button'] };
      if (opts.label === 'setup') {
        expect(prompt).toContain('["signup-new-user"]');
        return { error: 'stop after setup' };
      }
      return {};
    };
    const { calls, phases, logs, result } = await runWorkflow({ feature: 'the signup flow', baseUrl: 'http://localhost:3000' }, impl);
    expect(phases).toEqual(['Plan', 'Setup']);
    expect(calls[0]!.opts.agentType).toBe('paritest:planner');
    expect(calls[0]!.prompt).toContain('the signup flow');
    expect(logs.join()).toContain('no testID on the button');
    expect(result.error).toBe('stop after setup');
  });
});

describe('workflows/explore.js', () => {
  const explore = workflowSource('explore.js');

  it('explores per persona, reproduces each candidate independently, and drafts specs only for reproduced ones', async () => {
    const impl: AgentImpl = async (prompt, opts) => {
      if (opts.label === 'setup') {
        expect(prompt).toContain('explore-new-user');
        return { runId: 'run_e', leases: [{ leaseId: 'ls_1', specId: 'explore-new-user', platform: 'web' }, { leaseId: 'ls_2', specId: 'explore-edge-input', platform: 'web' }] };
      }
      if (opts.label === 'report') return { reportPath: '/p/report.html', summary: [] };
      if (opts.label?.startsWith('explore ')) {
        return prompt.includes('ls_1')
          ? { candidates: [{ title: 'Price missing on paywall', steps: ['Open', 'Tap Go Premium'], expected: 'a price', observed: 'none', evidenceIds: ['ev_000000000001'] }] }
          : { candidates: [{ title: 'Email field accepts spaces', steps: ['Open', 'Type " "'], expected: 'an error', observed: 'accepted' }] };
      }
      if (opts.label?.startsWith('reproduce ')) {
        // The reproducer never sees what the explorer observed.
        expect(prompt).not.toContain('observed');
        expect(prompt).toContain('Mode: reproduce');
        return prompt.includes('Price missing') ? { reproduced: true, findingId: 'fd_1' } : { reproduced: false, findingId: null };
      }
      if (opts.agentType === 'paritest:planner') {
        expect(prompt).toContain('Price missing on paywall');
        expect(prompt).not.toContain('Email field accepts spaces');
        return { specIds: ['paywall-price-shown'] };
      }
      throw new Error(`unexpected ${opts.label}`);
    };
    const { phases, result } = await runWorkflow({ baseUrl: 'http://localhost:8099', personas: ['new-user: first visit', 'edge-input: odd values'] }, impl, explore);
    expect(phases).toEqual(['Setup', 'Spec', 'Report']);
    expect(result).toMatchObject({ findings: ['fd_1'], draftSpecs: ['paywall-price-shown'] });
    expect(result.candidates).toEqual([
      { title: 'Price missing on paywall', reproduced: true, findingId: 'fd_1' },
      { title: 'Email field accepts spaces', reproduced: false, findingId: null },
    ]);
  });

  it('needs a base URL and a web profile', async () => {
    const never: AgentImpl = async () => ({});
    expect((await runWorkflow({}, never, explore)).result.error).toMatch(/baseUrl/);
    expect((await runWorkflow({ baseUrl: 'http://x', platform: 'android' }, never, explore)).result.error).toMatch(/web profiles/);
  });
});
