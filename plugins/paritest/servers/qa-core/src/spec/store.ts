import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import type { Context } from '../context.js';
import type { SpecRecord } from '../db/repositories.js';
import { resolveInsideRoots } from '../paths.js';
import { ToolError } from '../tools/result.js';
import type { Spec } from './types.js';
import { validateSpecYaml, type ValidationIssue } from './validate.js';

export type SaveStatus = 'created' | 'updated' | 'unchanged';

export interface SaveResult {
  status: SaveStatus;
  specId: string;
  version: number;
  hash: string;
  warnings: ValidationIssue[];
}

/** Reads spec YAML from a file inside the project folder, or one of the plugin's bundled demo specs. */
export function readSpecFile(ctx: Context, file: string): string {
  try {
    const roots = [ctx.projectDir, ...(ctx.pluginRoot ? [path.join(ctx.pluginRoot, 'demo', 'specs')] : [])];
    const real = resolveInsideRoots(file, ctx.projectDir, roots);
    return readFileSync(real, 'utf8');
  } catch (err) {
    throw new ToolError((err as Error).message);
  }
}

/**
 * Validates and stores a spec. Saving identical content is a no-op; changed content must bump
 * `version`, so a run can always be traced back to the exact spec it executed.
 */
export function saveSpec(ctx: Context, yamlText: string): SaveResult {
  const r = validateSpecYaml(yamlText);
  if (!r.valid || !r.spec || !r.hash) {
    throw new ToolError('spec is invalid; nothing was saved', { errors: r.errors, warnings: r.warnings });
  }
  const spec = r.spec;
  const { specs } = ctx.repos();
  const existing = specs.get(spec.id);
  if (existing && existing.hash === r.hash) {
    return { status: 'unchanged', specId: spec.id, version: existing.version, hash: r.hash, warnings: r.warnings };
  }
  if (existing && spec.version <= existing.version) {
    throw new ToolError(`spec "${spec.id}" changed but its version is still ${spec.version}; bump version to ${existing.version + 1}`, {
      storedVersion: existing.version,
    });
  }
  const record: SpecRecord = {
    id: spec.id,
    title: spec.title,
    version: spec.version,
    hash: r.hash,
    yaml: yamlText,
    platforms: spec.platforms,
    tags: spec.tags ?? [],
    updatedAt: ctx.now().toISOString(),
  };
  specs.upsert(record);
  return { status: existing ? 'updated' : 'created', specId: spec.id, version: spec.version, hash: r.hash, warnings: r.warnings };
}

const parsed = new Map<string, Spec>();

/** Loads a stored spec. Stored YAML was validated on save, so it is only parsed here. */
export function loadSpec(ctx: Context, id: string): { record: SpecRecord; spec: Spec } {
  const record = ctx.repos().specs.get(id);
  if (!record) throw new ToolError(`unknown spec id "${id}"`);
  let spec = parsed.get(record.hash);
  if (!spec) {
    spec = parse(record.yaml) as Spec;
    parsed.set(record.hash, spec);
  }
  return { record, spec };
}
