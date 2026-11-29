import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/** Thrown for invalid tool input; reported to the agent as an isError result, not a crash. */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

export function ok(data: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data };
}

export function fail(error: unknown): CallToolResult {
  const body =
    error instanceof ToolError
      ? { error: error.message, ...(error.details ? { details: error.details } : {}) }
      : { error: `internal error: ${error instanceof Error ? error.message : String(error)}` };
  return { isError: true, content: [{ type: 'text', text: JSON.stringify(body, null, 2) }] };
}

export async function guarded(fn: () => CallToolResult | Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    return fail(err);
  }
}
