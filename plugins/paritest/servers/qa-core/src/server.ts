import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Context } from './context.js';
import { registerRecordTools } from './tools/record.js';
import { registerReportTools } from './tools/report.js';
import { registerRunStatusTools, registerRunTools } from './tools/run.js';
import { registerSpecTools } from './tools/spec.js';

export const SERVER_NAME = 'qa-core';
export const SERVER_VERSION = '0.1.0';

export function createServer(ctx: Context): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'paritest qa-core holds all QA state (specs, runs, devices, steps, evidence, verdicts, parity diffs). ' +
        'Agents pass ids (runId, specId, evidenceId) between each other instead of long text.',
    },
  );
  registerSpecTools(server, ctx);
  registerRunTools(server, ctx);
  registerRunStatusTools(server, ctx);
  registerRecordTools(server, ctx);
  registerReportTools(server, ctx);
  return server;
}
