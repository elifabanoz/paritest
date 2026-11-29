// qa-core MCP stdio entry point. stdout carries the MCP protocol; all logs go to stderr.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, resolvePluginRoot, resolveProjectDir } from './context.js';
import { isSupportedNodeVersion, nodeVersionError } from './node-version.js';
import { createDefaultRuntime, createServer, SERVER_VERSION } from './server.js';
import { installSqliteWarningFilter } from './sqlite-warning.js';

async function main(): Promise<void> {
  if (!isSupportedNodeVersion(process.versions.node)) {
    process.stderr.write(`${nodeVersionError(process.versions.node)}\n`);
    process.exit(1);
  }
  installSqliteWarningFilter();

  const { projectDir, source } = resolveProjectDir(process.env, process.cwd());
  const pluginRoot = resolvePluginRoot(process.env, path.dirname(fileURLToPath(import.meta.url)));
  const ctx = createContext({ projectDir, pluginRoot });
  ctx.log(`v${SERVER_VERSION} starting; projectDir=${projectDir} (from ${source}); cwd=${process.cwd()}`);

  const runtime = createDefaultRuntime(ctx);
  const gateway = runtime.gateway;
  const server = createServer(ctx, runtime);
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Driver processes (and their browsers) must not outlive qa-core.
    void gateway
      .releaseAll()
      .catch(() => {})
      .finally(() => {
        ctx.close();
        process.exit(0);
      });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('close', shutdown);

  await server.connect(new StdioServerTransport());
  ctx.log('ready');
}

main().catch((err: unknown) => {
  process.stderr.write(`[qa-core] fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
