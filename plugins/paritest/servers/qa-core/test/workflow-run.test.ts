// Runs workflows/run.js against stubbed agent()/phase()/log() to check the orchestration logic.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'workflows', 'run.js'), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => (...args: unknown[]) => Promise<unknown>;

interface Call {
  prompt: string;
  opts: { agentType?: string; label?: string; phase?: string; schema?: unknown };
}

type AgentImpl = (prompt: string, opts: Call['opts']) => Promise<unknown>;

async function runWorkflow(args: unknown, impl: AgentImpl) {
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
  const body = `const Date = { now() { throw new Error('Date.now is not allowed') } }; const Math = Object.assign(Object.create(globalThis.Math), { random() { throw new Error('Math.random is not allowed') } });\n${source.replace(/^export const meta/m, 'const meta')}`;
  const parallel = async (thunks: (() => Promise<unknown>)[]) => Promise.all(thunks.map((t) => t().catch(() => null)));
  const fn = new AsyncFunction('agent', 'phase', 'log', 'args', 'parallel', body);
  const result = (await fn(agent, (p: string) => phases.push(p), (m: string) => logs.push(m), args, parallel)) as Record<string, unknown>;
  return { result, calls, logs, phases, maxInFlight };
}

const leases = (n: number) => Array.from({ length: n }, (_, i) => ({ leaseId: `ls_${i}`, specId: 'login', platform: ['web:desktop-chrome', 'web:iphone-webkit', 'web:pixel-chrome', 'web'][i % 4]! }));

function happy(n: number, runner: (prompt: string) => Promise<unknown> = async () => ({ status: 'completed', stepsRecorded: 5, blockers: [] })): AgentImpl {
  return async (prompt, opts) => {
    if (opts.label === 'setup') return { runId: 'run_1', leases: leases(n), skipped: [] };
    if (opts.label === 'report') return { reportPath: '/p/report.md', summary: ['login@web: completed'] };
    if (opts.agentType === 'paritest:oracle') return { verdicts: [{ assertionId: 'logged-in', verdict: 'pass', confidence: 0.9 }] };
    if (opts.agentType === 'paritest:parity-analyst') return { realDiffs: [{ diffId: 'df_1', key: 'trial_end', note: 'Invalid Date on WebKit' }], expectedDiffs: [] };
    await new Promise((r) => setTimeout(r, 10));
    return runner(prompt);
  };
}

describe('workflows/run.js', () => {
  it('sets up, runs one web runner per lease, then finishes and reports', async () => {
    const { result, calls, phases } = await runWorkflow({ specs: ['examples/specs/login.yaml'], platforms: ['web:desktop-chrome', 'web:iphone-webkit', 'web:pixel-chrome'], baseUrl: 'http://localhost:8081' }, happy(3));
    expect(phases).toEqual(['Setup', 'Execute', 'Parity', 'Report']);
    const types = calls.map((c) => c.opts.agentType);
    expect(types[0]).toBe('paritest:coordinator');
    expect(types.filter((t) => t === 'paritest:runners:web')).toHaveLength(3);
    expect(types.filter((t) => t === 'paritest:oracle')).toHaveLength(3);
    expect(types.slice(-2)).toEqual(['paritest:parity-analyst', 'paritest:coordinator']);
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
    expect((await runWorkflow({ specs: ['a'], baseUrl: 'x', platforms: ['android'] }, failing)).result.error).toMatch(/only web platforms/);
  });
});
