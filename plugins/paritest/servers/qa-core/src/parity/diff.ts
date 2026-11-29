// Parity diffing (ARCHITECTURE §5.2 parity_diff): aligns one spec's results across platforms by
// step id and observe key, compares normalized values, and applies the spec's expected_differences.
import { parsePrice } from '../normalize.js';
import { platformCovers } from '../spec/platform.js';
import { STATUS_KEY, type DifferenceRule, type ExpectedDifference, type Spec } from '../spec/types.js';

export type DiffKind = 'value' | 'missing' | 'status';

/** What one platform showed for a key. `undefined` = never observed (step not reached). */
export interface PlatformValue {
  raw: string | null;
  normalized: string | null;
}

export interface ParityInput {
  spec: Spec;
  /** Platforms (targets) of this spec in the run, in run order. */
  platforms: string[];
  /** platform -> observe key -> value. A missing key means it was never observed. */
  observations: Record<string, Record<string, PlatformValue>>;
  /** platform -> step id -> latest step status. A missing step means it was not run. */
  stepStatus: Record<string, Record<string, string>>;
}

export interface ParityDiff {
  /** Observe key, or `status:<stepId>` for step outcome differences. */
  key: string;
  stepId: string | null;
  kind: DiffKind;
  valuesByPlatform: Record<string, PlatformValue | null>;
  /** Decided by the spec's expected_differences; an analyst may override it later. */
  expected: boolean;
  rule: DifferenceRule | null;
  reason: string | null;
  /** One sentence for the report. */
  explanation: string;
}

const ABSENT = new Set([null, 'absent', '']);
const isAbsent = (v: PlatformValue | null | undefined) => v === undefined || v === null || ABSENT.has(v.normalized);

/** Comparable form of a value: never observed and absent are different things. */
function display(v: PlatformValue | null | undefined): string {
  if (v === undefined || v === null) return 'not observed';
  if (v.normalized === null || v.normalized === '') return 'absent';
  return v.normalized;
}

function describe(key: string, values: Record<string, PlatformValue | null>, platforms: string[]): string {
  const groups = new Map<string, string[]>();
  for (const p of platforms) {
    const d = display(values[p]);
    groups.set(d, [...(groups.get(d) ?? []), p]);
  }
  const parts = [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([value, ps]) => `${ps.join(', ')}: ${value === 'absent' || value === 'not observed' ? value : `"${value}"`}`);
  return `\`${key}\` differs — ${parts.join('; ')}.`;
}

function ruleHolds(rule: DifferenceRule, value: PlatformValue | null | undefined, reference: PlatformValue | null | undefined): boolean {
  const a = value?.normalized ?? null;
  const b = reference?.normalized ?? null;
  switch (rule) {
    case 'may_differ':
      return true;
    case 'may_be_absent':
      return isAbsent(value) || a === b;
    case 'case_insensitive':
      return a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
    case 'whitespace_insensitive':
      return a !== null && b !== null && a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
    case 'same_currency':
    case 'same_currency_and_tier': {
      const pa = value?.raw ? parsePrice(value.raw) : undefined;
      const pb = reference?.raw ? parsePrice(reference.raw) : undefined;
      if (!pa || !pb || !pa.currency || pa.currency !== pb.currency) return false;
      return rule === 'same_currency' || pa.period === pb.period;
    }
  }
}

/**
 * A rule explains a difference when the platforms outside its scope agree with each other and every
 * platform inside the scope satisfies the rule against them (or against each other, without an outside).
 */
function explains(rule: ExpectedDifference, values: Record<string, PlatformValue | null | undefined>, platforms: string[]): boolean {
  const inScope = (p: string) => !rule.platforms || rule.platforms.some((r) => platformCovers(r, p));
  const inside = platforms.filter(inScope);
  const outside = platforms.filter((p) => !inScope(p));
  if (inside.length === 0) return false;
  if (new Set(outside.map((p) => display(values[p]))).size > 1) return false;
  const reference = outside.length ? values[outside[0]!] : values[inside[0]!];
  return inside.every((p) => ruleHolds(rule.rule, values[p], reference));
}

function judge(spec: Spec, ruleKey: string, values: Record<string, PlatformValue | null | undefined>, platforms: string[]) {
  const rules = (spec.parity?.expected_differences ?? []).filter((r) => r.key === ruleKey);
  const hit = rules.find((r) => explains(r, values, platforms));
  return hit ? { expected: true, rule: hit.rule, reason: hit.reason } : { expected: false, rule: null, reason: null };
}

export function computeParity(input: ParityInput): ParityDiff[] {
  const { spec, platforms } = input;
  if (!spec.parity || platforms.length < 2) return [];
  const diffs: ParityDiff[] = [];
  const stepOfKey = new Map<string, string>();
  for (const s of spec.steps) for (const k of Object.keys(s.observe ?? {})) stepOfKey.set(k, s.id);

  // A platform with no observations at all cannot report values (e.g. Maestro replays): leave it out of
  // value comparisons instead of flagging every key as "not observed". Step outcomes still compare.
  const observing = platforms.filter((p) => Object.keys(input.observations[p] ?? {}).length > 0);
  for (const key of spec.parity.compare) {
    if (key === STATUS_KEY || observing.length < 2) continue;
    const values: Record<string, PlatformValue | null> = {};
    for (const p of observing) values[p] = input.observations[p]?.[key] ?? null;
    if (new Set(observing.map((p) => display(values[p] ?? undefined))).size <= 1) continue;
    const anyMissing = observing.some((p) => isAbsent(values[p]));
    diffs.push({
      key,
      stepId: stepOfKey.get(key) ?? null,
      kind: anyMissing ? 'missing' : 'value',
      valuesByPlatform: values,
      ...judge(spec, key, Object.fromEntries(observing.map((p) => [p, values[p] ?? undefined])), observing),
      explanation: describe(key, values, observing),
    });
  }

  if (spec.parity.compare.includes(STATUS_KEY)) {
    for (const step of spec.steps) {
      const values: Record<string, PlatformValue | null> = {};
      for (const p of platforms) {
        const s = input.stepStatus[p]?.[step.id];
        values[p] = { raw: s ?? 'not run', normalized: s ?? 'not run' };
      }
      if (new Set(platforms.map((p) => values[p]!.normalized)).size <= 1) continue;
      diffs.push({
        key: `${STATUS_KEY}:${step.id}`,
        stepId: step.id,
        kind: 'status',
        valuesByPlatform: values,
        ...judge(spec, STATUS_KEY, values, platforms),
        explanation: describe(`${step.id}`, values, platforms).replace(/^`([^`]+)` differs/, 'Step `$1` outcome differs'),
      });
    }
  }
  return diffs;
}
