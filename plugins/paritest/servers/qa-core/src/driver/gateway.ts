// Driver gateway (ARCHITECTURE §5.0). Each lease owns one driver MCP child process. Runner agents
// call driver tools only through here, so every call is traced, URL-guarded and its screenshots
// and snapshots become evidence automatically.
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { Context } from '../context.js';
import { attachEvidence } from '../tools/record.js';
import { ToolError } from '../tools/result.js';
import { runDirFor } from '../tools/run.js';
import { requireStep, requireTarget } from '../tools/target.js';
import { checkUrl, findUrls } from './hosts.js';

export interface DriverSession {
  /** Process id of the driver, when it runs as a child process. */
  pid?: number;
  launcher?: 'node' | 'npx';
  listTools(): Promise<Tool[]>;
  callTool(name: string, args: Record<string, unknown>, timeoutMs: number): Promise<CallToolResult>;
  close(): Promise<void>;
}

export interface DriverLaunch {
  leaseId: string;
  runId: string;
  platform: string;
  deviceId: string;
  /** Folder the driver may write files to (inside the run folder). */
  outputDir: string;
}

export type DriverFactory = (launch: DriverLaunch) => Promise<DriverSession>;

export interface LeaseInfo {
  leaseId: string;
  runId: string;
  platform: string;
  deviceId: string;
  acquiredAt: string;
  expiresAt: string;
}

interface ActiveLease extends LeaseInfo {
  session: DriverSession;
  ttlMs: number;
  timer: NodeJS.Timeout;
  tools?: Tool[];
}

export interface GatewayOptions {
  factory: DriverFactory;
  allowedHosts: readonly string[];
  /** Tools whose text output is an accessibility snapshot worth keeping as evidence. */
  snapshotTools?: RegExp;
  callTimeoutMs?: number;
  /** Rewrites arguments before they reach the driver, e.g. pinning mobile-mcp's `device`. */
  pinArgs?: (lease: LeaseInfo, tool: string, args: Record<string, unknown>) => Record<string, unknown>;
}

export const DEFAULT_TTL_SEC = 1800;
const MAX_TRACE_ARG = 2000;

export interface DriverCallMeta {
  specId?: string | undefined;
  stepId?: string | undefined;
  /** Stored with auto-attached evidence, e.g. "before" / "after". */
  phase?: string | undefined;
}

const SENSITIVE = /pass(word|wd|code)?|pwd|secret|token|otp|pin\b|cvc|cvv|card.?number|api.?key|auth/i;
const TYPED_VALUE_KEYS = new Set(['text', 'value', 'values']);

/**
 * Masks what was typed into sensitive fields (by target, field name or key) before it reaches
 * trace.jsonl. The driver still receives the real value.
 */
export function redactArgs(args: unknown, sensitiveContext = false): unknown {
  if (Array.isArray(args)) return args.map((a) => redactArgs(a, sensitiveContext));
  if (args === null || typeof args !== 'object') return args;
  const obj = args as Record<string, unknown>;
  const context =
    sensitiveContext ||
    ['target', 'element', 'name', 'ref', 'selector', 'label'].some((k) => typeof obj[k] === 'string' && SENSITIVE.test(obj[k] as string));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE.test(k) && typeof v === 'string') out[k] = '***';
    else if (context && TYPED_VALUE_KEYS.has(k) && v !== undefined) out[k] = '***';
    else out[k] = redactArgs(v, context && typeof v === 'object');
  }
  return out;
}

function truncateArgs(raw: Record<string, unknown>): Record<string, unknown> {
  const args = redactArgs(raw) as Record<string, unknown>;
  const s = JSON.stringify(args);
  return s.length <= MAX_TRACE_ARG ? args : { truncated: `${s.slice(0, MAX_TRACE_ARG)}…` };
}

export class DriverGateway {
  private readonly leases = new Map<string, ActiveLease>();
  private readonly snapshotTools: RegExp;
  private readonly callTimeoutMs: number;

  constructor(
    private readonly ctx: Context,
    private readonly options: GatewayOptions,
  ) {
    this.snapshotTools = options.snapshotTools ?? /snapshot|list_elements|accessibility/i;
    this.callTimeoutMs = options.callTimeoutMs ?? 120_000;
  }

  active(): LeaseInfo[] {
    return [...this.leases.values()].map(({ session: _s, timer: _t, tools: _x, ttlMs: _ttl, ...info }) => info);
  }

  async lease(input: { runId: string; platform: string; deviceId?: string | undefined; ttlSec?: number | undefined }): Promise<LeaseInfo> {
    const repos = this.ctx.repos();
    const run = repos.runs.get(input.runId);
    if (!run) throw new ToolError(`unknown run id "${input.runId}"`);
    if (run.status === 'finished') throw new ToolError(`run "${input.runId}" is finished`);
    if (!repos.runs.targets(input.runId).some((t) => t.platform === input.platform)) {
      throw new ToolError(`run "${input.runId}" has no targets on platform "${input.platform}"`);
    }

    const leaseId = `ls_${this.ctx.randomHex(4)}`;
    // Browsers are unlimited and isolated per lease; physical devices are not.
    const deviceId = input.deviceId ?? `${input.platform}#${leaseId}`;
    const ttlMs = Math.max(30, input.ttlSec ?? DEFAULT_TTL_SEC) * 1000;
    const now = this.ctx.now();
    const info: LeaseInfo = {
      leaseId,
      runId: input.runId,
      platform: input.platform,
      deviceId,
      acquiredAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    };

    repos.leases.releaseExpired(now.toISOString());
    // The partial unique index makes this the device mutex, across processes too.
    try {
      repos.leases.insert(info);
    } catch (err) {
      if (/UNIQUE constraint/.test(String(err))) {
        const holder = repos.leases.activeForDevice(deviceId);
        throw new ToolError(`device "${deviceId}" is already leased${holder ? ` by ${holder.leaseId} (run ${holder.runId}, expires ${holder.expiresAt})` : ''}`);
      }
      throw err;
    }

    const outputDir = path.join(runDirFor(this.ctx, input.runId), 'driver', leaseId);
    mkdirSync(outputDir, { recursive: true });
    let session: DriverSession;
    try {
      session = await this.options.factory({ leaseId, runId: input.runId, platform: input.platform, deviceId, outputDir });
    } catch (err) {
      repos.leases.release(leaseId, this.ctx.now().toISOString());
      throw new ToolError(`could not start the ${input.platform} driver: ${err instanceof Error ? err.message : String(err)}`);
    }
    const timer = this.expiryTimer(leaseId, ttlMs);
    this.leases.set(leaseId, { ...info, session, ttlMs, timer });
    this.trace(info, { event: 'lease', deviceId });
    return info;
  }

  private expiryTimer(leaseId: string, ttlMs: number): NodeJS.Timeout {
    const t = setTimeout(() => {
      this.ctx.log(`lease ${leaseId} expired; releasing`);
      void this.release(leaseId, 'expired').catch(() => {});
    }, ttlMs);
    t.unref();
    return t;
  }

  private get(leaseId: string): ActiveLease {
    const l = this.leases.get(leaseId);
    if (!l) throw new ToolError(`unknown or released lease "${leaseId}"`, { activeLeases: [...this.leases.keys()] });
    return l;
  }

  /** Sliding expiry: every call extends the lease by its TTL. */
  private touch(l: ActiveLease): void {
    clearTimeout(l.timer);
    l.timer = this.expiryTimer(l.leaseId, l.ttlMs);
    l.expiresAt = new Date(this.ctx.now().getTime() + l.ttlMs).toISOString();
    this.ctx.repos().leases.extend(l.leaseId, l.expiresAt);
  }

  async release(leaseId: string, reason = 'released'): Promise<LeaseInfo> {
    const l = this.get(leaseId);
    this.leases.delete(leaseId);
    clearTimeout(l.timer);
    this.ctx.repos().leases.release(leaseId, this.ctx.now().toISOString());
    this.trace(l, { event: 'release', reason });
    try {
      await l.session.close();
    } catch (err) {
      this.ctx.log(`closing driver for ${leaseId} failed: ${String(err)}`);
    }
    const { session: _s, timer: _t, tools: _x, ttlMs: _ttl, ...info } = l;
    return info;
  }

  /** Releases every active lease of a run (run_finish calls this, so a crashed runner leaves no browser behind). */
  async releaseRun(runId: string, reason = 'run finished'): Promise<string[]> {
    const ids = [...this.leases.values()].filter((l) => l.runId === runId).map((l) => l.leaseId);
    await Promise.all(ids.map((id) => this.release(id, reason).catch(() => {})));
    // Leases recorded by another qa-core process cannot be stopped from here, only marked released.
    const now = this.ctx.now().toISOString();
    for (const l of this.ctx.repos().leases.activeForRun(runId)) this.ctx.repos().leases.release(l.leaseId, now);
    return ids;
  }

  async releaseAll(): Promise<void> {
    await Promise.all([...this.leases.keys()].map((id) => this.release(id, 'shutdown').catch(() => {})));
  }

  async tools(leaseId: string): Promise<Tool[]> {
    const l = this.get(leaseId);
    this.touch(l);
    l.tools ??= await l.session.listTools();
    return l.tools;
  }

  async call(leaseId: string, tool: string, args: Record<string, unknown>, meta: DriverCallMeta = {}): Promise<CallToolResult> {
    const { result, evidenceIds } = await this.invoke(leaseId, tool, args, meta);
    if (evidenceIds.length === 0) return result;
    return { ...result, content: [...hideImages(result), { type: 'text', text: `[paritest] attached as evidence: ${evidenceIds.join(', ')}` }] };
  }

  /**
   * Screenshot and accessibility tree of the lease's current screen in one call, both stored as
   * evidence (driver_capture). Saves a runner one model turn per capture; the screenshot is not
   * sent back (runners never judge visuals), the tree is.
   */
  async capture(leaseId: string, meta: DriverCallMeta & { specId: string; stepId: string }, what: { screenshot?: boolean; tree?: boolean } = {}): Promise<CallToolResult> {
    const tools = captureToolsFor(this.get(leaseId).platform);
    const parts: { kind: string; result: CallToolResult; evidenceIds: string[] }[] = [];
    if (what.screenshot ?? true) parts.push({ kind: 'screenshot', ...(await this.invoke(leaseId, tools.screenshot.tool, tools.screenshot.args, meta)) });
    if (what.tree ?? true) parts.push({ kind: 'a11y_tree', ...(await this.invoke(leaseId, tools.tree.tool, tools.tree.args, meta)) });
    if (parts.length === 0) throw new ToolError('nothing to capture: screenshot and tree are both false');
    const labelled = parts.flatMap((p) => p.evidenceIds.map((id) => `${id} (${p.kind})`));
    const failed = parts.filter((p) => p.result.isError).map((p) => p.kind);
    return {
      content: [
        ...parts.flatMap((p) => hideImages(p.result)),
        { type: 'text', text: labelled.length ? `[paritest] attached as evidence: ${labelled.join(', ')}` : '[paritest] nothing was stored as evidence' },
      ],
      ...(failed.length ? { isError: true } : {}),
    };
  }

  private async invoke(leaseId: string, tool: string, args: Record<string, unknown>, meta: DriverCallMeta): Promise<{ result: CallToolResult; evidenceIds: string[] }> {
    const l = this.get(leaseId);
    this.touch(l);
    const key = meta.specId ? { runId: l.runId, specId: meta.specId, platform: l.platform } : undefined;
    if (key) {
      const { spec } = requireTarget(this.ctx, key);
      if (meta.stepId) requireStep(spec, meta.stepId);
    } else if (meta.stepId) {
      throw new ToolError('stepId needs specId');
    }

    for (const url of findUrls(args)) {
      const check = checkUrl(url, this.options.allowedHosts);
      if (!check.ok) {
        this.trace(l, { event: 'blocked', tool, specId: meta.specId, stepId: meta.stepId, reason: check.reason });
        throw new ToolError(`blocked by paritest safety: ${check.reason}. Only allowedHosts may be opened.`);
      }
    }
    let finalArgs = args;
    try {
      if (this.options.pinArgs) finalArgs = this.options.pinArgs(l, tool, args);
    } catch (err) {
      throw new ToolError(err instanceof Error ? err.message : String(err));
    }

    const started = Date.now();
    let result: CallToolResult;
    try {
      result = await l.session.callTool(tool, finalArgs, this.callTimeoutMs);
    } catch (err) {
      this.trace(l, { event: 'call', tool, args: truncateArgs(finalArgs), specId: meta.specId, stepId: meta.stepId, durationMs: Date.now() - started, error: String(err) });
      throw new ToolError(`driver call ${tool} failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    const evidenceIds: string[] = [];
    if (key) {
      const phase = meta.phase ? { phase: meta.phase } : {};
      for (const item of result.content ?? []) {
        if (item.type === 'image') {
          const ext = item.mimeType === 'image/jpeg' ? 'jpg' : 'png';
          const ev = attachEvidence(this.ctx, { ...key, stepId: meta.stepId, kind: 'screenshot', bytes: Buffer.from(item.data, 'base64'), extension: ext, meta: { tool, leaseId, ...phase } });
          evidenceIds.push(ev.id);
        } else if (item.type === 'text' && this.snapshotTools.test(tool) && !result.isError) {
          const ev = attachEvidence(this.ctx, { ...key, stepId: meta.stepId, kind: 'a11y_tree', text: item.text, extension: 'txt', meta: { tool, leaseId, ...phase } });
          evidenceIds.push(ev.id);
        }
      }
    }

    this.trace(l, {
      event: 'call', tool, args: truncateArgs(finalArgs), specId: meta.specId, stepId: meta.stepId,
      durationMs: Date.now() - started, isError: result.isError === true, evidenceIds,
    });
    return { result, evidenceIds };
  }

  private trace(l: LeaseInfo, entry: Record<string, unknown>): void {
    const file = path.join(runDirFor(this.ctx, l.runId), 'trace.jsonl');
    const line = { ts: this.ctx.now().toISOString(), leaseId: l.leaseId, platform: l.platform, ...entry };
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      appendFileSync(file, `${JSON.stringify(line)}\n`, 'utf8');
    } catch (err) {
      this.ctx.log(`trace write failed: ${String(err)}`);
    }
  }
}

/**
 * Runners never judge visuals, so a stored screenshot is not sent back into their context (images
 * are the most expensive tokens). The oracle reads it from evidence instead.
 */
function hideImages(result: CallToolResult): CallToolResult['content'] {
  return (result.content ?? []).map((item) =>
    item.type === 'image' ? { type: 'text' as const, text: '[paritest] screenshot stored as evidence (not shown to runners)' } : item,
  );
}

/** The driver tools that take a screenshot and read the accessibility tree, per platform. */
export function captureToolsFor(platform: string): { screenshot: { tool: string; args: Record<string, unknown> }; tree: { tool: string; args: Record<string, unknown> } } {
  const base = platform.split(':')[0];
  if (base === 'android' || base === 'ios') {
    return { screenshot: { tool: 'mobile_take_screenshot', args: {} }, tree: { tool: 'mobile_list_elements_on_screen', args: {} } };
  }
  return { screenshot: { tool: 'browser_take_screenshot', args: { scale: 'css' } }, tree: { tool: 'browser_snapshot', args: {} } };
}
