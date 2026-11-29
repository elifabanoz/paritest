import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateSpecYaml } from '../src/spec/validate.js';

// Every spec shipped in examples/specs must stay valid against the current schema.
const dir = path.join(import.meta.dirname, '..', '..', '..', '..', '..', 'examples', 'specs');
const files = readdirSync(dir).filter((f) => f.endsWith('.yaml'));

describe('example specs', () => {
  it('exist', () => expect(files.length).toBeGreaterThan(0));
  it.each(files)('%s is valid without warnings', (file) => {
    const r = validateSpecYaml(readFileSync(path.join(dir, file), 'utf8'));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
});

describe('bundled demo', () => {
  const plugin = path.join(import.meta.dirname, '..', '..', '..');
  it('ships the same specs as examples/specs and a web build', () => {
    for (const f of ['login.yaml', 'paywall.yaml']) {
      expect(readFileSync(path.join(plugin, 'demo', 'specs', f), 'utf8')).toBe(readFileSync(path.join(dir, f), 'utf8'));
    }
    expect(readFileSync(path.join(plugin, 'demo', 'web', 'index.html'), 'utf8')).toContain('<div id="root">');
  });
});
