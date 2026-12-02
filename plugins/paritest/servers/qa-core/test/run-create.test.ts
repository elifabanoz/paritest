import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Context } from '../src/context.js';
import { RUN_ID_PATTERN } from '../src/ids.js';
import { ToolError } from '../src/tools/result.js';
import { chooseParallel, createRun } from '../src/tools/run.js';
import { testContext } from './helpers.js';

let ctx: Context;
let cleanup: () => void;

beforeEach(() => {
  ({ ctx, cleanup } = testContext());
  const { specs } = ctx.repos();
  const spec = (id: string, platforms: string[]) =>
    specs.upsert({ id, title: id, version: 1, hash: 'h', yaml: 'y', platforms, tags: [], updatedAt: 'now' });
  spec('login', ['web', 'android', 'ios']);
  spec('web-only', ['web']);
  spec('iphone-only', ['web:iphone-webkit']);
});
afterEach(() => cleanup());

describe('run_create', () => {
  it('creates a run, its folder and one queued target per spec x platform', () => {
    const r = createRun(ctx, { specIds: ['login', 'web-only'], platforms: ['web', 'android'], mode: 'agentic' });
    expect(r.runId).toMatch(RUN_ID_PATTERN);
    expect(r.runId).toBe('run_20261129-191530_000000');
    expect(r.createdAt).toBe('2026-11-29T19:15:30.000Z');
    expect(r.runDir).toBe(path.join(ctx.projectDir, '.paritest', 'runs', r.runId));
    expect(existsSync(path.join(r.runDir, 'evidence'))).toBe(true);
    expect(r.targets).toEqual([
      { specId: 'login', platform: 'web', status: 'queued' },
      { specId: 'login', platform: 'android', status: 'queued' },
      { specId: 'web-only', platform: 'web', status: 'queued' },
    ]);
    expect(r.skipped).toEqual([{ specId: 'web-only', platform: 'android', reason: 'spec declares platforms [web]' }]);

    const { runs } = ctx.repos();
    expect(runs.get(r.runId)).toMatchObject({ status: 'created', mode: 'agentic', specIds: ['login', 'web-only'] });
    expect(runs.targets(r.runId)).toHaveLength(3);
  });

  it('lets a bare platform in the spec cover requested profiles, but not the other way round', () => {
    const r = createRun(ctx, { specIds: ['login', 'iphone-only'], platforms: ['web:iphone-webkit', 'web:pixel-chrome'], mode: 'agentic' });
    expect(r.targets.map((t) => `${t.specId}@${t.platform}`)).toEqual([
      'login@web:iphone-webkit',
      'login@web:pixel-chrome',
      'iphone-only@web:iphone-webkit',
    ]);
    expect(() => createRun(ctx, { specIds: ['iphone-only'], platforms: ['web'], mode: 'agentic' })).toThrow(/no spec supports/);
  });

  it('gives each run a distinct id', () => {
    const a = createRun(ctx, { specIds: ['login'], platforms: ['web'], mode: 'replay' });
    const b = createRun(ctx, { specIds: ['login'], platforms: ['web'], mode: 'replay' });
    expect(a.runId).not.toBe(b.runId);
  });

  it('rejects unknown spec ids', () => {
    try {
      createRun(ctx, { specIds: ['login', 'ghost'], platforms: ['web'], mode: 'agentic' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ToolError);
      expect((err as ToolError).details).toEqual({ missing: ['ghost'] });
    }
  });

  it('rejects duplicate spec ids or platforms', () => {
    expect(() => createRun(ctx, { specIds: ['login', 'login'], platforms: ['web'], mode: 'agentic' })).toThrow(/duplicate/);
    expect(() => createRun(ctx, { specIds: ['login'], platforms: ['web', 'web'], mode: 'agentic' })).toThrow(/duplicate/);
  });

  it('leaves no run folder behind when nothing is created', () => {
    expect(() => createRun(ctx, { specIds: ['web-only'], platforms: ['android'], mode: 'agentic' })).toThrow();
    expect(existsSync(path.join(ctx.dataDir, 'runs'))).toBe(false);
  });

  it('runs 6 targets at once when free memory holds six browsers (~3.2 GB), else 4, and says why', () => {
    const GB = 1024 ** 3;
    expect(chooseParallel(8 * GB)).toEqual({ max: 6, freeMemoryGb: 8, reason: '8 GB free memory >= 3.2 GB that 6 browsers need' });
    expect(chooseParallel(3.2 * GB).max).toBe(6);
    expect(chooseParallel(3.1 * GB)).toEqual({ max: 4, freeMemoryGb: 3.1, reason: 'only 3.1 GB free memory, under the 3.2 GB that 6 browsers need' });
    expect(createRun(ctx, { specIds: ['login'], platforms: ['web'], mode: 'agentic' }, 2 * GB).parallel.max).toBe(4);
  });
});
