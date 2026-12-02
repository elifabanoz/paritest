// An in-memory stand-in for a driver MCP (Playwright / mobile-mcp) used by gateway tests.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { DriverFactory, DriverLaunch, DriverSession } from '../src/driver/gateway.js';

// 1x1 transparent PNG.
export const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export interface FakeDriverLog {
  launches: DriverLaunch[];
  calls: { leaseId: string; tool: string; args: Record<string, unknown> }[];
  closed: string[];
}

export function fakeDriverFactory(): { factory: DriverFactory; log: FakeDriverLog } {
  const log: FakeDriverLog = { launches: [], calls: [], closed: [] };
  const factory: DriverFactory = async (launch) => {
    log.launches.push(launch);
    let page = 'about:blank';
    const server = new McpServer({ name: 'fake-driver', version: '0.0.0' });
    const record = (tool: string, args: Record<string, unknown>) => log.calls.push({ leaseId: launch.leaseId, tool, args });
    server.registerTool('browser_navigate', { inputSchema: { url: z.string() } }, async (args) => {
      record('browser_navigate', args);
      page = args.url;
      return { content: [{ type: 'text', text: `Navigated to ${page}` }] };
    });
    server.registerTool('browser_snapshot', { inputSchema: {} }, async () => {
      record('browser_snapshot', {});
      return { content: [{ type: 'text', text: `- Page URL: ${page}\n- button "Go Premium" [ref=e2]` }] };
    });
    server.registerTool('browser_take_screenshot', { inputSchema: {} }, async () => {
      record('browser_take_screenshot', {});
      return { content: [{ type: 'image', data: PNG_1PX, mimeType: 'image/png' }] };
    });
    server.registerTool('mobile_take_screenshot', { inputSchema: { device: z.string() } }, async (args) => {
      record('mobile_take_screenshot', args);
      return { content: [{ type: 'image', data: PNG_1PX, mimeType: 'image/png' }] };
    });
    server.registerTool('mobile_list_elements_on_screen', { inputSchema: { device: z.string() } }, async (args) => {
      record('mobile_list_elements_on_screen', args);
      return { content: [{ type: 'text', text: 'android.widget.Button "Go Premium" resource-id=upgrade-button bounds=[0,0][100,40]' }] };
    });
    server.registerTool('mobile_tap', { inputSchema: { device: z.string(), x: z.number(), y: z.number() } }, async (args) => {
      record('mobile_tap', args);
      return { content: [{ type: 'text', text: `tapped on ${args.device}` }] };
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'gateway', version: '0.0.0' });
    await Promise.all([server.connect(b), client.connect(a)]);
    const session: DriverSession = {
      listTools: async () => (await client.listTools()).tools,
      callTool: async (name, args) => (await client.callTool({ name, arguments: args })) as Awaited<ReturnType<DriverSession['callTool']>>,
      close: async () => {
        log.closed.push(launch.leaseId);
        await client.close();
      },
    };
    return session;
  };
  return { factory, log };
}
