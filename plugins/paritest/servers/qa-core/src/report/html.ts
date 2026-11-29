// Single-file HTML parity report: steps x platforms with the screenshot of each step, real
// differences framed in red with a one-sentence explanation, verdicts and expected differences.
// Everything that came from the app under test is HTML-escaped.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Context } from '../context.js';
import type { DiffRecord, EvidenceRecord, StepRecord, VerdictRecord } from '../db/repositories.js';
import { loadSpec } from '../spec/store.js';
import type { Spec } from '../spec/types.js';
import { ToolError } from '../tools/result.js';
import { runDirFor } from '../tools/run.js';

export const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

/** Platforms whose value is not the most common one: these cells get the red frame. */
export function oddPlatforms(d: DiffRecord, platforms: readonly string[]): string[] {
  const shown = (p: string) => {
    const v = d.valuesByPlatform[p];
    return v === undefined || v === null ? '∅not-observed' : (v.normalized ?? '∅absent');
  };
  const counts = new Map<string, number>();
  for (const p of platforms) counts.set(shown(p), (counts.get(shown(p)) ?? 0) + 1);
  const max = Math.max(...counts.values());
  const majorities = [...counts.entries()].filter(([, n]) => n === max);
  // No single majority (e.g. two platforms that disagree): every platform is part of the difference.
  if (majorities.length !== 1) return [...platforms];
  return platforms.filter((p) => shown(p) !== majorities[0]![0]);
}

interface Cell {
  step: StepRecord | undefined;
  screenshot: EvidenceRecord | undefined;
}

function pickScreenshot(evidence: readonly EvidenceRecord[], stepId: string): EvidenceRecord | undefined {
  const shots = evidence.filter((e) => e.kind === 'screenshot' && e.stepId === stepId);
  return shots.filter((e) => e.meta.phase === 'after').at(-1) ?? shots.at(-1);
}

function imageSrc(runDir: string, e: EvidenceRecord, embed: boolean): string {
  if (!embed) return e.path.split('/').map(encodeURIComponent).join('/');
  try {
    const ext = path.extname(e.path).slice(1).toLowerCase();
    return `data:${MIME[ext] ?? 'application/octet-stream'};base64,${readFileSync(path.join(runDir, e.path)).toString('base64')}`;
  } catch {
    return '';
  }
}

const VERDICT_CLASS: Record<string, string> = { pass: 'ok', fail: 'bad', inconclusive: 'warn' };
const STATUS_CLASS: Record<string, string> = { done: 'ok', completed: 'ok', skipped: 'muted', blocked: 'bad', error: 'bad', running: 'warn', queued: 'muted' };

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--ink:#16181d;--muted:#667085;--line:#e4e7ec;--bad:#d92d20;--bad-bg:#fef3f2;--ok:#079455;--ok-bg:#ecfdf3;--warn:#b54708;--warn-bg:#fffaeb;--exp:#475467;--exp-bg:#f2f4f7}
@media (prefers-color-scheme:dark){:root{--bg:#0c111d;--card:#161b26;--ink:#f5f5f6;--muted:#94969c;--line:#2a303c;--bad:#f97066;--bad-bg:#2b1716;--ok:#47cd89;--ok-bg:#112a1e;--warn:#fdb022;--warn-bg:#2a2112;--exp:#cecfd2;--exp-bg:#1f242f}}
*{box-sizing:border-box}body{margin:0;font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink)}
main{max-width:1440px;margin:0 auto;padding:32px 24px 64px}h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:40px 0 12px}h3{font-size:14px;margin:24px 0 8px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}.muted{color:var(--muted)}
.meta{display:flex;flex-wrap:wrap;gap:8px 20px;color:var(--muted);font-size:13px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:20px 0}.tile{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}.tile b{display:block;font-size:26px;line-height:1.2}.tile.bad b{color:var(--bad)}.tile.ok b{color:var(--ok)}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap}.pill.ok{background:var(--ok-bg);color:var(--ok)}.pill.bad{background:var(--bad-bg);color:var(--bad)}.pill.warn{background:var(--warn-bg);color:var(--warn)}.pill.muted,.pill.exp{background:var(--exp-bg);color:var(--exp)}
.findings{list-style:none;padding:0;margin:0;display:grid;gap:8px}.findings li{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--bad);border-radius:8px;padding:10px 14px}.findings li.exp{border-left-color:var(--line)}
.scroll{overflow-x:auto}table{border-collapse:separate;border-spacing:0;width:100%}th,td{text-align:left;vertical-align:top;padding:8px 10px;border-bottom:1px solid var(--line)}th{font-size:12px;color:var(--muted);font-weight:600}
.grid td.cell{min-width:220px}.shot{position:relative;border:2px solid var(--line);border-radius:10px;overflow:hidden;background:var(--card);max-width:300px}.shot img{display:block;width:100%;height:auto;max-height:420px;object-fit:contain;object-position:top;cursor:zoom-in;background:#fff}
.shot.diff{border-color:var(--bad);box-shadow:0 0 0 3px var(--bad-bg)}.shot.empty{height:120px;display:flex;align-items:center;justify-content:center;color:var(--muted)}
.why{margin-top:6px;font-size:12.5px;color:var(--bad)}.step-intent{max-width:260px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:4px 12px 8px}
dialog{border:0;padding:0;background:transparent;max-width:95vw;max-height:95vh}dialog img{max-width:95vw;max-height:95vh;display:block;border-radius:8px}dialog::backdrop{background:rgba(0,0,0,.7)}
footer{margin-top:48px;color:var(--muted);font-size:12px}
`;

export interface HtmlOptions {
  embedImages?: boolean;
}

export function renderHtml(ctx: Context, runId: string, options: HtmlOptions = {}): { html: string; counts: { realDiffs: number; expectedDiffs: number; fail: number; pass: number; inconclusive: number } } {
  const embed = options.embedImages !== false;
  const repos = ctx.repos();
  const run = repos.runs.get(runId);
  if (!run) throw new ToolError(`unknown run id "${runId}"`);
  const runDir = runDirFor(ctx, runId);
  const targets = repos.runs.targets(runId);
  const diffs = repos.diffs.forRun(runId);
  const verdicts = repos.verdicts.forRun(runId);
  const order = (p: string) => run.platforms.indexOf(p);

  const counts = {
    realDiffs: diffs.filter((d) => !d.expected).length,
    expectedDiffs: diffs.filter((d) => d.expected).length,
    pass: verdicts.filter((v) => v.verdict === 'pass').length,
    fail: verdicts.filter((v) => v.verdict === 'fail').length,
    inconclusive: verdicts.filter((v) => v.verdict === 'inconclusive').length,
  };

  const parts: string[] = [];
  parts.push(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`);
  parts.push(`<title>paritest report ${esc(run.id)}</title><style>${CSS}</style></head><body><main>`);
  parts.push(`<h1>paritest parity report</h1><div class="meta"><span class="mono">${esc(run.id)}</span><span>${esc(run.createdAt)}</span><span>mode ${esc(run.mode)}</span><span>status ${esc(run.status)}</span></div>`);
  parts.push(`<div class="tiles">`);
  parts.push(`<div class="tile ${counts.realDiffs ? 'bad' : 'ok'}"><b>${counts.realDiffs}</b>cross-platform difference${counts.realDiffs === 1 ? '' : 's'}</div>`);
  parts.push(`<div class="tile"><b>${counts.expectedDiffs}</b>expected difference${counts.expectedDiffs === 1 ? '' : 's'} filtered</div>`);
  parts.push(`<div class="tile ${counts.fail ? 'bad' : ''}"><b>${counts.fail}</b>failed assertion${counts.fail === 1 ? '' : 's'}</div>`);
  parts.push(`<div class="tile ok"><b>${counts.pass}</b>passed assertion${counts.pass === 1 ? '' : 's'}</div>`);
  parts.push(`<div class="tile"><b>${run.platforms.length}</b>platform${run.platforms.length === 1 ? '' : 's'}: ${run.platforms.map(esc).join(', ')}</div>`);
  parts.push(`</div>`);

  for (const specId of run.specIds) {
    const spec: Spec = loadSpec(ctx, specId).spec;
    const platforms = targets.filter((t) => t.specId === specId).map((t) => t.platform).sort((a, b) => order(a) - order(b));
    const specDiffs = diffs.filter((d) => d.specId === specId);
    const real = specDiffs.filter((d) => !d.expected);
    const expected = specDiffs.filter((d) => d.expected);
    parts.push(`<h2>${esc(spec.title)} <span class="muted mono">${esc(spec.id)} v${spec.version}</span></h2>`);

    // Findings first: what a reader came for.
    if (real.length || expected.length) {
      parts.push(`<ul class="findings">`);
      for (const d of real) parts.push(`<li><span class="pill bad">difference</span> ${esc(d.explanation)}${d.analystNote ? ` <span class="muted">— ${esc(d.analystNote)}</span>` : ''}</li>`);
      for (const d of expected) {
        const why = d.analystNote ?? d.reason ?? '';
        parts.push(`<li class="exp"><span class="pill exp">expected</span> ${esc(d.explanation)}${why ? ` <span class="muted">— ${esc(why)}${d.rule ? ` (${esc(d.rule)})` : ''}</span>` : ''}</li>`);
      }
      parts.push(`</ul>`);
    } else if (platforms.length > 1 && spec.parity) {
      parts.push(`<p class="muted">No differences between ${platforms.map(esc).join(', ')}.</p>`);
    }

    // Verdicts: assertion x platform.
    const specVerdicts = verdicts.filter((v) => v.specId === specId);
    if (spec.assertions?.length) {
      parts.push(`<h3>Assertions</h3><div class="card scroll"><table><thead><tr><th>Assertion</th>${platforms.map((p) => `<th>${esc(p)}</th>`).join('')}</tr></thead><tbody>`);
      for (const a of spec.assertions) {
        const cells = platforms.map((p) => {
          const v: VerdictRecord | undefined = specVerdicts.find((x) => x.assertionId === a.id && x.platform === p);
          if (!v) return `<td><span class="pill muted">not judged</span></td>`;
          return `<td><span class="pill ${VERDICT_CLASS[v.verdict]}">${esc(v.verdict)}</span> <span class="muted">${Math.round(v.confidence * 100)}%</span><div class="muted">${esc(v.reasoning)}</div></td>`;
        });
        parts.push(`<tr><td><code>${esc(a.id)}</code><div class="muted">${esc(a.check)}</div></td>${cells.join('')}</tr>`);
      }
      parts.push(`</tbody></table></div>`);
    }

    // The grid: steps x platforms with screenshots.
    const perTarget = new Map(
      platforms.map((p) => {
        const key = { runId, specId, platform: p };
        const steps = repos.steps.forTarget(key);
        const latest = new Map<string, StepRecord>();
        for (const s of steps) latest.set(s.stepId, s);
        return [p, { latest, evidence: repos.evidence.forTarget(key) }] as const;
      }),
    );
    parts.push(`<h3>Steps</h3><div class="card scroll"><table class="grid"><thead><tr><th>Step</th>${platforms.map((p) => `<th>${esc(p)} <span class="pill ${STATUS_CLASS[targets.find((t) => t.specId === specId && t.platform === p)?.status ?? ''] ?? 'muted'}">${esc(targets.find((t) => t.specId === specId && t.platform === p)?.status)}</span></th>`).join('')}</tr></thead><tbody>`);
    for (const step of spec.steps) {
      const stepReal = real.filter((d) => d.stepId === step.id);
      const flagged = new Map<string, string[]>();
      for (const d of stepReal) for (const p of oddPlatforms(d, platforms)) flagged.set(p, [...(flagged.get(p) ?? []), d.explanation]);
      const cells = platforms.map((p) => {
        const t = perTarget.get(p)!;
        const cell: Cell = { step: t.latest.get(step.id), screenshot: pickScreenshot(t.evidence, step.id) };
        const reasons = flagged.get(p);
        const status = cell.step ? `<span class="pill ${STATUS_CLASS[cell.step.status] ?? 'muted'}">${esc(cell.step.status)}</span>` : `<span class="pill muted">not run</span>`;
        const img = cell.screenshot ? imageSrc(runDir, cell.screenshot, embed) : '';
        const shot = img
          ? `<div class="shot${reasons ? ' diff' : ''}"><img loading="lazy" alt="${esc(`${step.id} on ${p}`)}" src="${img}"></div>`
          : `<div class="shot empty${reasons ? ' diff' : ''}">no screenshot</div>`;
        const why = reasons ? reasons.map((r) => `<div class="why">${esc(r)}</div>`).join('') : '';
        return `<td class="cell">${status}${shot}${why}</td>`;
      });
      parts.push(`<tr><td class="step-intent"><code>${esc(step.id)}</code><div class="muted">${esc(step.intent)}</div></td>${cells.join('')}</tr>`);
    }
    parts.push(`</tbody></table></div>`);

    // Observations side by side.
    const keys = spec.steps.flatMap((s) => Object.keys(s.observe ?? {}));
    if (keys.length) {
      const values = new Map(platforms.map((p) => [p, new Map(repos.observations.forTarget({ runId, specId, platform: p }).map((o) => [o.key, o] as const))] as const));
      parts.push(`<h3>Observations</h3><div class="card scroll"><table><thead><tr><th>Key</th>${platforms.map((p) => `<th>${esc(p)}</th>`).join('')}</tr></thead><tbody>`);
      for (const key of keys) {
        const d = specDiffs.find((x) => x.key === key);
        const odd = d && !d.expected ? new Set(oddPlatforms(d, platforms)) : new Set<string>();
        const cells = platforms.map((p) => {
          const o = values.get(p)?.get(key);
          const text = o ? (o.rawValue === null ? '<span class="muted">absent</span>' : esc(o.rawValue)) : '<span class="muted">not observed</span>';
          const norm = o?.normalizedValue && o.normalizedValue !== o.rawValue ? `<div class="muted mono">${esc(o.normalizedValue)}</div>` : '';
          return `<td${odd.has(p) ? ' style="color:var(--bad);font-weight:600"' : ''}>${text}${norm}</td>`;
        });
        const tag = d ? (d.expected ? ' <span class="pill exp">expected</span>' : ' <span class="pill bad">differs</span>') : '';
        parts.push(`<tr><td><code>${esc(key)}</code>${tag}</td>${cells.join('')}</tr>`);
      }
      parts.push(`</tbody></table></div>`);
    }
  }

  parts.push(`<footer>Generated by paritest qa-core at ${esc(ctx.now().toISOString())}. Step outcomes say whether a step could be performed; verdicts come from an independent oracle that judged only the recorded evidence.</footer>`);
  parts.push(`</main><dialog id="zoom"><img alt=""></dialog><script>
const d=document.getElementById('zoom'),z=d.querySelector('img');
document.addEventListener('click',e=>{const t=e.target;if(t.matches('.shot img')){z.src=t.src;z.alt=t.alt;d.showModal()}else if(t.closest('dialog'))d.close()});
</script></body></html>`);
  return { html: parts.join('\n'), counts };
}
