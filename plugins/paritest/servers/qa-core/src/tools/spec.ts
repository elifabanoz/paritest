import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Context } from '../context.js';
import { loadSpec, readSpecFile, saveSpec } from '../spec/store.js';
import { MAX_SPEC_BYTES, validateSpecYaml } from '../spec/validate.js';
import { guarded, ok, ToolError } from './result.js';

export const SPEC_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const yamlOrPath = {
  yaml: z.string().min(1).max(MAX_SPEC_BYTES).optional().describe('The full spec as YAML text'),
  path: z.string().min(1).optional().describe('Or: path to a spec YAML file inside the project, absolute or relative to the project folder'),
};

function sourceYaml(ctx: Context, input: { yaml?: string | undefined; path?: string | undefined }): string {
  if ((input.yaml === undefined) === (input.path === undefined)) throw new ToolError('pass exactly one of "yaml" or "path"');
  return input.yaml ?? readSpecFile(ctx, input.path!);
}

export function registerSpecTools(server: McpServer, ctx: Context): void {
  server.registerTool(
    'spec_validate',
    {
      title: 'Validate a paritest spec',
      description:
        'Validate a paritest spec (YAML text or a file path) against the JSON Schema and semantic rules: unique step and assertion ids, ' +
        'assertion evidence_from refers to existing steps, parity keys exist as observe keys, overrides target declared platforms. ' +
        'Returns { valid, errors[], warnings[], specId?, hash? }. Does not save anything.',
      inputSchema: yamlOrPath,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      guarded(() => {
        const r = validateSpecYaml(sourceYaml(ctx, input));
        return ok({
          valid: r.valid,
          errors: r.errors,
          warnings: r.warnings,
          ...(r.spec ? { specId: r.spec.id, version: r.spec.version, platforms: r.spec.platforms } : {}),
          ...(r.hash ? { hash: r.hash } : {}),
        });
      }),
  );

  server.registerTool(
    'spec_save',
    {
      title: 'Validate and save a paritest spec',
      description:
        'Validate a spec (YAML text or a file path) and store it in qa-core. Identical content is a no-op ("unchanged"); ' +
        'changed content must bump `version`. Specs passed as YAML text are also written to .paritest/specs/<id>.yaml. Returns { status: created|updated|unchanged, specId, version, hash, warnings[], file? }.',
      inputSchema: yamlOrPath,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      guarded(() => {
        const yaml = sourceYaml(ctx, input);
        const r = saveSpec(ctx, yaml);
        // Specs written by agents land in .paritest/specs so people can read and edit them.
        let file: string | undefined;
        if (input.yaml !== undefined && r.status !== 'unchanged') {
          mkdirSync(path.join(ctx.dataDir, 'specs'), { recursive: true });
          file = path.join(ctx.dataDir, 'specs', `${r.specId}.yaml`);
          writeFileSync(file, yaml, 'utf8');
        }
        return ok({ ...r, ...(file ? { file } : {}) });
      }),
  );

  server.registerTool(
    'spec_get',
    {
      title: 'Get a saved paritest spec',
      description: 'Return a saved spec as parsed JSON plus its YAML, version and hash.',
      inputSchema: { specId: z.string().regex(SPEC_ID) },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ specId }) =>
      guarded(() => {
        const { record, spec } = loadSpec(ctx, specId);
        return ok({ specId, version: record.version, hash: record.hash, updatedAt: record.updatedAt, spec, yaml: record.yaml });
      }),
  );

  server.registerTool(
    'spec_list',
    {
      title: 'List saved paritest specs',
      description: 'List saved specs, optionally only those having every given tag.',
      inputSchema: { tags: z.array(z.string().regex(SPEC_ID)).optional().describe('Only specs that have all of these tags') },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ tags }) =>
      guarded(() => {
        const specs = ctx
          .repos()
          .specs.list()
          .filter((s) => !tags?.length || tags.every((t) => s.tags.includes(t)))
          .map(({ id, title, version, platforms, tags: specTags, updatedAt }) => ({ id, title, version, platforms, tags: specTags, updatedAt }));
        return ok({ specs });
      }),
  );
}
