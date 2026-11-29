import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Context } from '../context.js';
import type { EvidenceRecord, StepRecord } from '../db/repositories.js';
import { renderHtml } from '../report/html.js';
import { loadSpec } from '../spec/store.js';
import type { Spec } from '../spec/types.js';
import { guarded, ok, ToolError } from './result.js';
import { runDirFor } from './run.js';

export const REPORT_FORMATS = ['md', 'html'] as const;
type ReportFormat = (typeof REPORT_FORMATS)[number];

const STATUS_ICON: Record<string, string> = {
  done: '✅', completed: '✅', skipped: '⏭️', blocked: '⛔', error: '❌', running: '⏳', queued: '·',
};

/** Escapes text for a Markdown table cell. */
const cell = (s: string | null | undefined): string =>
  (s ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>').trim() || '—';

const VERDICT_ICON: Record<string, string> = { pass: '✅', fail: '❌', inconclusive: '❔' };

const icon = (status: string) => `${STATUS_ICON[status] ?? ''} ${status}`.trim();

function evidenceLinks(ids: readonly string[], byId: ReadonlyMap<string, EvidenceRecord>): string {
  const links = ids.map((id) => {
    const e = byId.get(id);
    return e ? `[${e.kind}](${encodeURI(e.path)})` : id;
  });
  return links.length ? links.join(' ') : '—';
}

export function renderMarkdown(ctx: Context, runId: string): { markdown: string; summary: string[] } {
  const repos = ctx.repos();
  const run = repos.runs.get(runId);
  if (!run) throw new ToolError(`unknown run id "${runId}"`);
  const targets = repos.runs.targets(runId);
  const specs = new Map<string, Spec>();
  for (const id of run.specIds) specs.set(id, loadSpec(ctx, id).spec);

  const out: string[] = [];
  out.push(`# paritest report — \`${run.id}\``, '');
  out.push('| | |', '|---|---|');
  out.push(`| Mode | ${run.mode} |`, `| Status | ${run.status} |`, `| Created | ${run.createdAt} |`);
  if (run.finishedAt) out.push(`| Finished | ${run.finishedAt} |`);
  out.push(`| Platforms | ${run.platforms.join(', ')} |`, `| Specs | ${run.specIds.join(', ')} |`, '');
  out.push('> Step outcomes record whether each step **could be performed**. They are not verdicts: assertions are judged separately by the oracle from evidence.', '');

  // Overview: specs x platforms.
  out.push('## Overview', '');
  out.push(`| Spec | ${run.platforms.join(' | ')} |`, `|---|${run.platforms.map(() => '---').join('|')}|`);
  const summary: string[] = [];
  for (const specId of run.specIds) {
    const row = run.platforms.map((p) => {
      const t = targets.find((x) => x.specId === specId && x.platform === p);
      return t ? icon(t.status) : 'n/a';
    });
    out.push(`| ${cell(specs.get(specId)?.title ?? specId)} | ${row.join(' | ')} |`);
  }
  out.push('');

  const findings = repos.findings.forRun(runId);
  if (findings.length) {
    out.push('## Findings', '');
    for (const fd of findings) {
      out.push(`- **${fd.severity}** · ${fd.category.replace('_', ' ')} · ${fd.title} (\`${fd.id}\`)`);
      out.push('', '  <details><summary>report</summary>', '', ...fd.bodyMd.split('\n').map((l) => `  ${l}`), '', '  </details>', '');
    }
    out.push('');
  }

  for (const specId of run.specIds) {
    const spec = specs.get(specId)!;
    out.push(`## ${cell(spec.title)} (\`${spec.id}\` v${spec.version})`, '');

    const specDiffs = repos.diffs.forRun(runId).filter((d) => d.specId === specId);
    if (specDiffs.length) {
      out.push('### Parity', '');
      for (const d of specDiffs.filter((x) => !x.expected)) out.push(`- ❗ **difference** — ${d.explanation}${d.analystNote ? ` _(${d.analystNote})_` : ''}`);
      for (const d of specDiffs.filter((x) => x.expected)) out.push(`- ✓ expected — ${d.explanation} _(${d.analystNote ?? d.reason ?? ''}${d.rule ? `, ${d.rule}` : ''})_`);
      out.push('');
    }
    const specVerdicts = repos.verdicts.forRun(runId).filter((v) => v.specId === specId);
    if (spec.assertions?.length && specVerdicts.length) {
      out.push('### Assertions', '');
      out.push(`| Assertion | ${run.platforms.join(' | ')} |`, `|---|${run.platforms.map(() => '---').join('|')}|`);
      for (const a of spec.assertions) {
        const row = run.platforms.map((p) => {
          const v = specVerdicts.find((x) => x.assertionId === a.id && x.platform === p);
          return v ? `${VERDICT_ICON[v.verdict]} ${v.verdict} (${Math.round(v.confidence * 100)}%)<br><sub>${cell(v.reasoning)}</sub>` : 'not judged';
        });
        out.push(`| \`${a.id}\` | ${row.join(' | ')} |`);
      }
      out.push('');
    }

    const order = (p: string) => run.platforms.indexOf(p);
    const specTargets = targets.filter((t) => t.specId === specId).sort((a, b) => order(a.platform) - order(b.platform));

    for (const t of specTargets) {
      const steps = repos.steps.forTarget(t);
      const evidence = repos.evidence.forTarget(t);
      const byId = new Map(evidence.map((e) => [e.id, e] as const));
      const latest = new Map<string, StepRecord>();
      for (const s of steps) latest.set(s.stepId, s);
      const done = [...latest.values()].filter((s) => s.status === 'done').length;
      summary.push(`${spec.id}@${t.platform}: ${t.status} (${done}/${spec.steps.length} steps done, ${evidence.length} evidence)`);

      out.push(`### ${t.platform} — ${icon(t.status)}`, '');
      out.push('| Step | Intent | Outcome | Attempts | Evidence | Note |', '|---|---|---|---|---|---|');
      for (const step of spec.steps) {
        const s = latest.get(step.id);
        const attempts = steps.filter((x) => x.stepId === step.id).length;
        out.push(
          `| \`${step.id}\` | ${cell(step.intent)} | ${s ? icon(s.status) : 'not run'} | ${attempts || '—'} | ${s ? evidenceLinks(s.evidenceIds, byId) : '—'} | ${cell(s?.note)} |`,
        );
      }
      out.push('');
    }

    // Observations side by side: the input to parity diffing.
    const keys = spec.steps.flatMap((s) => Object.keys(s.observe ?? {}));
    if (keys.length) {
      const platforms = specTargets.map((t) => t.platform);
      const values = new Map(specTargets.map((t) => [t.platform, new Map(repos.observations.forTarget(t).map((o) => [o.key, o] as const))] as const));
      out.push('### Observations', '');
      out.push(`| Key | ${platforms.join(' | ')} | Same? |`, `|---|${platforms.map(() => '---').join('|')}|---|`);
      for (const key of keys) {
        const obs = platforms.map((p) => values.get(p)?.get(key));
        const normalized = new Set(obs.map((o) => o?.normalizedValue ?? '∅'));
        const cells = obs.map((o) => (o ? `${cell(o.rawValue)}<br><sub>${cell(o.normalizedValue)}</sub>` : 'not observed'));
        const same = platforms.length < 2 || obs.every((o) => o === undefined) ? '—' : normalized.size === 1 && !obs.includes(undefined) ? 'yes' : '**no**';
        out.push(`| \`${key}\` | ${cells.join(' | ')} | ${same} |`);
      }
      out.push('');
    }
  }

  out.push('---', `_Generated by paritest qa-core at ${ctx.now().toISOString()}. Evidence paths are relative to this file._`, '');
  return { markdown: out.join('\n'), summary };
}

export function renderReport(ctx: Context, runId: string, format: ReportFormat) {
  const { markdown, summary } = renderMarkdown(ctx, runId);
  const file = path.join(runDirFor(ctx, runId), `report.${format}`);
  if (format === 'html') {
    const { html, counts } = renderHtml(ctx, runId);
    writeFileSync(file, html, 'utf8');
    return { runId, format, path: file, summary, counts };
  }
  writeFileSync(file, markdown, 'utf8');
  return { runId, format, path: file, summary };
}

export function registerReportTools(server: McpServer, ctx: Context): void {
  server.registerTool(
    'report_render',
    {
      title: 'Render a run report',
      description:
        'Write the run report into the run folder. md: step outcomes, parity findings, verdicts and observations. ' +
        'html: one shareable file with a steps x platforms screenshot grid, real differences framed in red with a one-sentence explanation, ' +
        'verdicts and the expected differences that were filtered. Returns { path, summary[] } (html also { counts }).',
      inputSchema: { runId: z.string().min(1).max(64), format: z.enum(REPORT_FORMATS).default('md') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ runId, format }) => guarded(() => ok({ ...renderReport(ctx, runId, format) })),
  );
}
