import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Context } from '../context.js';
import { MAX_SPEC_BYTES, validateSpecYaml } from '../spec/validate.js';
import { guarded, ok } from './result.js';

export function registerSpecTools(server: McpServer, _ctx: Context): void {
  server.registerTool(
    'spec_validate',
    {
      title: 'Validate a paritest spec',
      description:
        'Validate a paritest spec (YAML) against the JSON Schema and semantic rules: unique step and assertion ids, ' +
        'assertion evidence_from refers to existing steps, parity keys exist as observe keys, overrides target declared platforms. ' +
        'Returns { valid, errors[], warnings[], specId?, hash? }. Does not save anything.',
      inputSchema: {
        yaml: z.string().min(1).max(MAX_SPEC_BYTES).describe('The full spec as YAML text'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ yaml }) =>
      guarded(() => {
        const r = validateSpecYaml(yaml);
        return ok({
          valid: r.valid,
          errors: r.errors,
          warnings: r.warnings,
          ...(r.spec ? { specId: r.spec.id, version: r.spec.version, platforms: r.spec.platforms } : {}),
          ...(r.hash ? { hash: r.hash } : {}),
        });
      }),
  );
}
