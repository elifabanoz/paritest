import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createContext, type Context } from '../src/context.js';

export const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');

export function tempDir(prefix = 'paritest-'): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A context on a temp project dir with a fixed clock and deterministic ids. */
export function testContext(): { ctx: Context; dir: string; cleanup: () => void } {
  const { dir, cleanup } = tempDir();
  let counter = 0;
  const ctx = createContext({
    projectDir: dir,
    now: () => new Date('2026-11-29T19:15:30.000Z'),
    randomHex: (bytes) => (counter++).toString(16).padStart(bytes * 2, '0'),
    log: () => {},
  });
  return {
    ctx,
    dir,
    cleanup: () => {
      ctx.close();
      cleanup();
    },
  };
}
