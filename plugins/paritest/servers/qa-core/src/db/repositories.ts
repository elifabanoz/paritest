// Repository layer: the only place that writes SQL against the qa-core schema.
import type { SqlDatabase } from './driver.js';

export type RunMode = 'agentic' | 'replay' | 'explore';
export type RunStatus = 'created' | 'running' | 'finished' | 'error';
export type TargetStatus = 'queued' | 'running' | 'completed' | 'blocked' | 'error';
export type StepStatus = 'done' | 'blocked' | 'error' | 'skipped';
export type EvidenceKind = 'screenshot' | 'a11y_tree' | 'console' | 'network' | 'logcat' | 'video' | 'observation';

export const EVIDENCE_KINDS = ['screenshot', 'a11y_tree', 'console', 'network', 'logcat', 'video', 'observation'] as const satisfies readonly EvidenceKind[];
export const STEP_STATUSES = ['done', 'blocked', 'error', 'skipped'] as const satisfies readonly StepStatus[];

export interface SpecRecord {
  id: string;
  title: string;
  version: number;
  hash: string;
  yaml: string;
  platforms: string[];
  tags: string[];
  updatedAt: string;
}

export interface RunRecord {
  id: string;
  createdAt: string;
  mode: RunMode;
  status: RunStatus;
  specIds: string[];
  platforms: string[];
  finishedAt: string | null;
}

export interface TargetKey {
  runId: string;
  specId: string;
  platform: string;
}

export interface TargetRecord extends TargetKey {
  deviceId: string | null;
  status: TargetStatus;
}

export interface StepRecord extends TargetKey {
  id: number;
  stepId: string;
  attempt: number;
  action: string | null;
  status: StepStatus;
  startedAt: string;
  durationMs: number | null;
  note: string | null;
  evidenceIds: string[];
}

export interface EvidenceRecord extends TargetKey {
  id: string;
  stepId: string | null;
  kind: EvidenceKind;
  /** Path relative to the run folder, with forward slashes. */
  path: string;
  sha256: string;
  meta: Record<string, unknown>;
  createdAt: string;
}

export interface ObservationRecord extends TargetKey {
  stepId: string;
  key: string;
  rawValue: string | null;
  normalizedValue: string | null;
  evidenceId: string | null;
}

const json = <T>(s: string): T => JSON.parse(s) as T;

interface SpecRow { id: string; title: string; version: number; hash: string; yaml: string; platforms: string; tags: string; updated_at: string }
interface RunRow { id: string; created_at: string; mode: RunMode; status: RunStatus; spec_ids: string; platforms: string; finished_at: string | null }
interface TargetRow { run_id: string; spec_id: string; platform: string; device_id: string | null; status: TargetStatus }
interface StepRow { id: number; run_id: string; spec_id: string; platform: string; step_id: string; attempt: number; action: string | null; status: StepStatus; started_at: string; duration_ms: number | null; note: string | null; evidence_ids: string | null }
interface EvidenceRow { id: string; run_id: string; spec_id: string; platform: string; step_id: string | null; kind: EvidenceKind; path: string; sha256: string; meta: string; created_at: string }
interface ObservationRow { run_id: string; spec_id: string; platform: string; step_id: string; key: string; raw_value: string | null; normalized_value: string | null; evidence_id: string | null }

const toSpec = (r: SpecRow): SpecRecord => ({
  id: r.id, title: r.title, version: r.version, hash: r.hash, yaml: r.yaml,
  platforms: json<string[]>(r.platforms), tags: json<string[]>(r.tags), updatedAt: r.updated_at,
});
const toRun = (r: RunRow): RunRecord => ({
  id: r.id, createdAt: r.created_at, mode: r.mode, status: r.status,
  specIds: json<string[]>(r.spec_ids), platforms: json<string[]>(r.platforms), finishedAt: r.finished_at,
});
const toTarget = (r: TargetRow): TargetRecord => ({ runId: r.run_id, specId: r.spec_id, platform: r.platform, deviceId: r.device_id, status: r.status });
const toStep = (r: StepRow): StepRecord => ({
  id: r.id, runId: r.run_id, specId: r.spec_id, platform: r.platform, stepId: r.step_id, attempt: r.attempt,
  action: r.action, status: r.status, startedAt: r.started_at, durationMs: r.duration_ms, note: r.note,
  evidenceIds: r.evidence_ids ? json<string[]>(r.evidence_ids) : [],
});
const toEvidence = (r: EvidenceRow): EvidenceRecord => ({
  id: r.id, runId: r.run_id, specId: r.spec_id, platform: r.platform, stepId: r.step_id, kind: r.kind,
  path: r.path, sha256: r.sha256, meta: json<Record<string, unknown>>(r.meta), createdAt: r.created_at,
});
const toObservation = (r: ObservationRow): ObservationRecord => ({
  runId: r.run_id, specId: r.spec_id, platform: r.platform, stepId: r.step_id, key: r.key,
  rawValue: r.raw_value, normalizedValue: r.normalized_value, evidenceId: r.evidence_id,
});

export class SpecRepository {
  constructor(private readonly db: SqlDatabase) {}

  get(id: string): SpecRecord | undefined {
    const row = this.db.get<SpecRow>('SELECT * FROM specs WHERE id = ?', [id]);
    return row ? toSpec(row) : undefined;
  }

  getMany(ids: readonly string[]): SpecRecord[] {
    return ids.map((id) => this.get(id)).filter((s): s is SpecRecord => s !== undefined);
  }

  list(): SpecRecord[] {
    return this.db.all<SpecRow>('SELECT * FROM specs ORDER BY id').map(toSpec);
  }

  /** Stores the current spec and appends it to the version history. */
  upsert(spec: SpecRecord): void {
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO specs (id, title, version, hash, yaml, platforms, tags, updated_at)
         VALUES (:id, :title, :version, :hash, :yaml, :platforms, :tags, :updated_at)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title, version = excluded.version, hash = excluded.hash, yaml = excluded.yaml,
           platforms = excluded.platforms, tags = excluded.tags, updated_at = excluded.updated_at`,
        {
          id: spec.id, title: spec.title, version: spec.version, hash: spec.hash, yaml: spec.yaml,
          platforms: JSON.stringify(spec.platforms), tags: JSON.stringify(spec.tags), updated_at: spec.updatedAt,
        },
      );
      this.db.run(
        `INSERT INTO spec_versions (spec_id, version, hash, yaml, saved_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(spec_id, version) DO UPDATE SET hash = excluded.hash, yaml = excluded.yaml, saved_at = excluded.saved_at`,
        [spec.id, spec.version, spec.hash, spec.yaml, spec.updatedAt],
      );
    });
  }

  versions(id: string): { version: number; hash: string; savedAt: string }[] {
    return this.db
      .all<{ version: number; hash: string; saved_at: string }>('SELECT version, hash, saved_at FROM spec_versions WHERE spec_id = ? ORDER BY version', [id])
      .map((r) => ({ version: r.version, hash: r.hash, savedAt: r.saved_at }));
  }
}

export class RunRepository {
  constructor(private readonly db: SqlDatabase) {}

  /** Inserts a run and its targets atomically. */
  create(run: RunRecord, targets: readonly Omit<TargetRecord, 'runId'>[]): void {
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO runs (id, created_at, mode, status, spec_ids, platforms, finished_at)
         VALUES (:id, :created_at, :mode, :status, :spec_ids, :platforms, :finished_at)`,
        {
          id: run.id, created_at: run.createdAt, mode: run.mode, status: run.status,
          spec_ids: JSON.stringify(run.specIds), platforms: JSON.stringify(run.platforms), finished_at: run.finishedAt,
        },
      );
      for (const t of targets) {
        this.db.run('INSERT INTO targets (run_id, spec_id, platform, device_id, status) VALUES (?, ?, ?, ?, ?)', [run.id, t.specId, t.platform, t.deviceId, t.status]);
      }
    });
  }

  get(id: string): RunRecord | undefined {
    const row = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [id]);
    return row ? toRun(row) : undefined;
  }

  setStatus(id: string, status: RunStatus, finishedAt: string | null = null): void {
    this.db.run('UPDATE runs SET status = ?, finished_at = ? WHERE id = ?', [status, finishedAt, id]);
  }

  targets(runId: string): TargetRecord[] {
    return this.db.all<TargetRow>('SELECT * FROM targets WHERE run_id = ? ORDER BY spec_id, platform', [runId]).map(toTarget);
  }

  target(key: TargetKey): TargetRecord | undefined {
    const row = this.db.get<TargetRow>('SELECT * FROM targets WHERE run_id = ? AND spec_id = ? AND platform = ?', [key.runId, key.specId, key.platform]);
    return row ? toTarget(row) : undefined;
  }

  setTargetStatus(key: TargetKey, status: TargetStatus): void {
    this.db.run('UPDATE targets SET status = ? WHERE run_id = ? AND spec_id = ? AND platform = ?', [status, key.runId, key.specId, key.platform]);
  }
}

export class StepRepository {
  constructor(private readonly db: SqlDatabase) {}

  nextAttempt(key: TargetKey, stepId: string): number {
    const row = this.db.get<{ n: number | null }>(
      'SELECT MAX(attempt) AS n FROM steps WHERE run_id = ? AND spec_id = ? AND platform = ? AND step_id = ?',
      [key.runId, key.specId, key.platform, stepId],
    );
    return (row?.n ?? 0) + 1;
  }

  insert(step: Omit<StepRecord, 'id'>): StepRecord {
    const r = this.db.run(
      `INSERT INTO steps (run_id, spec_id, platform, step_id, attempt, action, status, started_at, duration_ms, note, evidence_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [step.runId, step.specId, step.platform, step.stepId, step.attempt, step.action, step.status, step.startedAt, step.durationMs, step.note, JSON.stringify(step.evidenceIds)],
    );
    return { ...step, id: Number(r.lastInsertRowid) };
  }

  forTarget(key: TargetKey): StepRecord[] {
    return this.db
      .all<StepRow>('SELECT * FROM steps WHERE run_id = ? AND spec_id = ? AND platform = ? ORDER BY id', [key.runId, key.specId, key.platform])
      .map(toStep);
  }

  forRun(runId: string): StepRecord[] {
    return this.db.all<StepRow>('SELECT * FROM steps WHERE run_id = ? ORDER BY id', [runId]).map(toStep);
  }
}

export class EvidenceRepository {
  constructor(private readonly db: SqlDatabase) {}

  insert(e: EvidenceRecord): void {
    this.db.run(
      `INSERT INTO evidence (id, run_id, spec_id, platform, step_id, kind, path, sha256, meta, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [e.id, e.runId, e.specId, e.platform, e.stepId, e.kind, e.path, e.sha256, JSON.stringify(e.meta), e.createdAt],
    );
  }

  get(id: string): EvidenceRecord | undefined {
    const row = this.db.get<EvidenceRow>('SELECT * FROM evidence WHERE id = ?', [id]);
    return row ? toEvidence(row) : undefined;
  }

  forTarget(key: TargetKey): EvidenceRecord[] {
    return this.db
      .all<EvidenceRow>('SELECT * FROM evidence WHERE run_id = ? AND spec_id = ? AND platform = ? ORDER BY created_at, id', [key.runId, key.specId, key.platform])
      .map(toEvidence);
  }

  countForRun(runId: string): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM evidence WHERE run_id = ?', [runId])?.n ?? 0;
  }
}

export class ObservationRepository {
  constructor(private readonly db: SqlDatabase) {}

  /** One value per (target, key); recording again replaces it (e.g. after a retry). */
  upsert(o: ObservationRecord): void {
    this.db.run(
      `INSERT INTO observations (run_id, spec_id, platform, step_id, key, raw_value, normalized_value, evidence_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, spec_id, platform, key) DO UPDATE SET
         step_id = excluded.step_id, raw_value = excluded.raw_value,
         normalized_value = excluded.normalized_value, evidence_id = excluded.evidence_id`,
      [o.runId, o.specId, o.platform, o.stepId, o.key, o.rawValue, o.normalizedValue, o.evidenceId],
    );
  }

  forTarget(key: TargetKey): ObservationRecord[] {
    return this.db
      .all<ObservationRow>('SELECT * FROM observations WHERE run_id = ? AND spec_id = ? AND platform = ? ORDER BY key', [key.runId, key.specId, key.platform])
      .map(toObservation);
  }
}

export interface LeaseRow {
  leaseId: string;
  runId: string;
  platform: string;
  deviceId: string;
  acquiredAt: string;
  expiresAt: string;
}

export class LeaseRepository {
  constructor(private readonly db: SqlDatabase) {}

  /** Throws a UNIQUE constraint error when the device already has an active lease. */
  insert(l: LeaseRow): void {
    this.db.run(
      'INSERT INTO leases (id, run_id, platform, device_id, acquired_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      [l.leaseId, l.runId, l.platform, l.deviceId, l.acquiredAt, l.expiresAt],
    );
  }

  activeForDevice(deviceId: string): LeaseRow | undefined {
    const r = this.db.get<{ id: string; run_id: string; platform: string; device_id: string; acquired_at: string; expires_at: string }>(
      'SELECT * FROM leases WHERE device_id = ? AND released_at IS NULL',
      [deviceId],
    );
    return r && { leaseId: r.id, runId: r.run_id, platform: r.platform, deviceId: r.device_id, acquiredAt: r.acquired_at, expiresAt: r.expires_at };
  }

  extend(leaseId: string, expiresAt: string): void {
    this.db.run('UPDATE leases SET expires_at = ? WHERE id = ? AND released_at IS NULL', [expiresAt, leaseId]);
  }

  release(leaseId: string, at: string): void {
    this.db.run('UPDATE leases SET released_at = ? WHERE id = ? AND released_at IS NULL', [at, leaseId]);
  }

  /** Releases leases left active by a qa-core process that died (their drivers died with it). */
  releaseExpired(now: string): number {
    return this.db.run('UPDATE leases SET released_at = ? WHERE released_at IS NULL AND expires_at < ?', [now, now]).changes;
  }

  activeForRun(runId: string): LeaseRow[] {
    return this.db
      .all<{ id: string; run_id: string; platform: string; device_id: string; acquired_at: string; expires_at: string }>(
        'SELECT * FROM leases WHERE run_id = ? AND released_at IS NULL ORDER BY acquired_at',
        [runId],
      )
      .map((r) => ({ leaseId: r.id, runId: r.run_id, platform: r.platform, deviceId: r.device_id, acquiredAt: r.acquired_at, expiresAt: r.expires_at }));
  }
}

export type Verdict = 'pass' | 'fail' | 'inconclusive';
export const VERDICTS = ['pass', 'fail', 'inconclusive'] as const satisfies readonly Verdict[];

export interface VerdictRecord extends TargetKey {
  assertionId: string;
  verdict: Verdict;
  confidence: number;
  reasoning: string;
  evidenceIds: string[];
  createdAt: string;
}

interface VerdictRow { run_id: string; spec_id: string; platform: string; assertion_id: string; verdict: Verdict; confidence: number; reasoning: string; evidence_ids: string; created_at: string }

export class VerdictRepository {
  constructor(private readonly db: SqlDatabase) {}

  /** One verdict per (target, assertion); judging again replaces it. */
  upsert(v: VerdictRecord): void {
    this.db.run(
      `INSERT INTO verdicts (run_id, spec_id, platform, assertion_id, verdict, confidence, reasoning, evidence_ids, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, spec_id, platform, assertion_id) DO UPDATE SET
         verdict = excluded.verdict, confidence = excluded.confidence, reasoning = excluded.reasoning,
         evidence_ids = excluded.evidence_ids, created_at = excluded.created_at`,
      [v.runId, v.specId, v.platform, v.assertionId, v.verdict, v.confidence, v.reasoning, JSON.stringify(v.evidenceIds), v.createdAt],
    );
  }

  forRun(runId: string): VerdictRecord[] {
    return this.db
      .all<VerdictRow>('SELECT * FROM verdicts WHERE run_id = ? ORDER BY spec_id, platform, assertion_id', [runId])
      .map((r) => ({
        runId: r.run_id, specId: r.spec_id, platform: r.platform, assertionId: r.assertion_id, verdict: r.verdict,
        confidence: r.confidence, reasoning: r.reasoning, evidenceIds: json<string[]>(r.evidence_ids), createdAt: r.created_at,
      }));
  }
}

export interface DiffRecord {
  id: string;
  runId: string;
  specId: string;
  key: string;
  stepId: string | null;
  kind: string;
  valuesByPlatform: Record<string, { raw: string | null; normalized: string | null } | null>;
  /** Current decision: the spec rule's, unless an analyst annotated the diff. */
  expected: boolean;
  ruleExpected: boolean;
  rule: string | null;
  reason: string | null;
  explanation: string;
  analystNote: string | null;
  annotatedAt: string | null;
}

interface DiffRow { id: string; run_id: string; spec_id: string; key: string; step_id: string | null; kind: string; values_by_platform: string; expected: number | null; rule_expected: number | null; rule: string | null; reason: string | null; explanation: string; analyst_note: string | null; annotated_at: string | null }

const toDiff = (r: DiffRow): DiffRecord => ({
  id: r.id, runId: r.run_id, specId: r.spec_id, key: r.key, stepId: r.step_id, kind: r.kind,
  valuesByPlatform: json<DiffRecord['valuesByPlatform']>(r.values_by_platform),
  expected: r.expected === 1, ruleExpected: r.rule_expected === 1, rule: r.rule, reason: r.reason,
  explanation: r.explanation, analystNote: r.analyst_note, annotatedAt: r.annotated_at,
});

export class DiffRepository {
  constructor(private readonly db: SqlDatabase) {}

  /**
   * Replaces the computed diffs of one spec in a run. Annotations survive a recompute for diffs
   * that still exist (same deterministic id); diffs that disappeared are removed.
   */
  replaceForSpec(runId: string, specId: string, diffs: readonly Omit<DiffRecord, 'expected' | 'analystNote' | 'annotatedAt'>[]): DiffRecord[] {
    return this.db.transaction(() => {
      const keep = new Set(diffs.map((d) => d.id));
      for (const old of this.forSpec(runId, specId)) if (!keep.has(old.id)) this.db.run('DELETE FROM diffs WHERE id = ?', [old.id]);
      for (const d of diffs) {
        this.db.run(
          `INSERT INTO diffs (id, run_id, spec_id, key, step_id, kind, values_by_platform, expected, rule_expected, rule, reason, explanation)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             step_id = excluded.step_id, kind = excluded.kind, values_by_platform = excluded.values_by_platform,
             rule_expected = excluded.rule_expected, rule = excluded.rule, reason = excluded.reason, explanation = excluded.explanation,
             expected = CASE WHEN diffs.annotated_at IS NULL THEN excluded.expected ELSE diffs.expected END`,
          [d.id, runId, specId, d.key, d.stepId, d.kind, JSON.stringify(d.valuesByPlatform), d.ruleExpected ? 1 : 0, d.ruleExpected ? 1 : 0, d.rule, d.reason, d.explanation],
        );
      }
      return this.forSpec(runId, specId);
    });
  }

  get(id: string): DiffRecord | undefined {
    const r = this.db.get<DiffRow>('SELECT * FROM diffs WHERE id = ?', [id]);
    return r ? toDiff(r) : undefined;
  }

  forSpec(runId: string, specId: string): DiffRecord[] {
    return this.db.all<DiffRow>('SELECT * FROM diffs WHERE run_id = ? AND spec_id = ? ORDER BY step_id, key', [runId, specId]).map(toDiff);
  }

  forRun(runId: string): DiffRecord[] {
    return this.db.all<DiffRow>('SELECT * FROM diffs WHERE run_id = ? ORDER BY spec_id, step_id, key', [runId]).map(toDiff);
  }

  annotate(id: string, expected: boolean, note: string, at: string): void {
    this.db.run('UPDATE diffs SET expected = ?, analyst_note = ?, annotated_at = ? WHERE id = ?', [expected ? 1 : 0, note, at, id]);
  }
}

export type FlakeOutcome = 'pass' | 'fail' | 'flaky';

export interface FlakeRecord {
  specId: string;
  platform: string;
  stepId: string | null;
  runId: string;
  outcome: FlakeOutcome;
  recordedAt: string;
}

export class FlakeRepository {
  constructor(private readonly db: SqlDatabase) {}

  insert(r: FlakeRecord): void {
    this.db.run('INSERT INTO flake_history (spec_id, platform, step_id, run_id, outcome, recorded_at) VALUES (?, ?, ?, ?, ?, ?)', [r.specId, r.platform, r.stepId, r.runId, r.outcome, r.recordedAt]);
  }

  /** Most recent first. */
  history(specId: string, platform?: string, limit = 50): FlakeRecord[] {
    const rows = platform
      ? this.db.all<{ spec_id: string; platform: string; step_id: string | null; run_id: string; outcome: FlakeOutcome; recorded_at: string }>(
          'SELECT * FROM flake_history WHERE spec_id = ? AND platform = ? ORDER BY id DESC LIMIT ?', [specId, platform, limit])
      : this.db.all<{ spec_id: string; platform: string; step_id: string | null; run_id: string; outcome: FlakeOutcome; recorded_at: string }>(
          'SELECT * FROM flake_history WHERE spec_id = ? ORDER BY id DESC LIMIT ?', [specId, limit]);
    return rows.map((r) => ({ specId: r.spec_id, platform: r.platform, stepId: r.step_id, runId: r.run_id, outcome: r.outcome, recordedAt: r.recorded_at }));
  }
}

export type FindingCategory = 'product_bug' | 'test_bug' | 'environment' | 'flaky';
export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low';
export const FINDING_CATEGORIES = ['product_bug', 'test_bug', 'environment', 'flaky'] as const satisfies readonly FindingCategory[];
export const FINDING_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const satisfies readonly FindingSeverity[];

export interface FindingRecord {
  id: string;
  runId: string;
  category: FindingCategory;
  severity: FindingSeverity;
  title: string;
  bodyMd: string;
  linkedVerdicts: string[];
  linkedDiffs: string[];
  createdAt: string;
}

export class FindingRepository {
  constructor(private readonly db: SqlDatabase) {}

  insert(f: FindingRecord): void {
    this.db.run(
      'INSERT INTO findings (id, run_id, category, severity, title, body_md, linked_verdicts, linked_diffs, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [f.id, f.runId, f.category, f.severity, f.title, f.bodyMd, JSON.stringify(f.linkedVerdicts), JSON.stringify(f.linkedDiffs), f.createdAt],
    );
  }

  forRun(runId: string): FindingRecord[] {
    return this.db
      .all<{ id: string; run_id: string; category: FindingCategory; severity: FindingSeverity; title: string; body_md: string; linked_verdicts: string; linked_diffs: string; created_at: string }>(
        "SELECT * FROM findings WHERE run_id = ? ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, created_at",
        [runId],
      )
      .map((r) => ({
        id: r.id, runId: r.run_id, category: r.category, severity: r.severity, title: r.title, bodyMd: r.body_md,
        linkedVerdicts: json<string[]>(r.linked_verdicts), linkedDiffs: json<string[]>(r.linked_diffs), createdAt: r.created_at,
      }));
  }
}

export interface Repositories {
  flakes: FlakeRepository;
  findings: FindingRepository;
  verdicts: VerdictRepository;
  diffs: DiffRepository;
  leases: LeaseRepository;
  specs: SpecRepository;
  runs: RunRepository;
  steps: StepRepository;
  evidence: EvidenceRepository;
  observations: ObservationRepository;
}

export function createRepositories(db: SqlDatabase): Repositories {
  return {
    flakes: new FlakeRepository(db),
    findings: new FindingRepository(db),
    verdicts: new VerdictRepository(db),
    diffs: new DiffRepository(db),
    leases: new LeaseRepository(db),
    specs: new SpecRepository(db),
    runs: new RunRepository(db),
    steps: new StepRepository(db),
    evidence: new EvidenceRepository(db),
    observations: new ObservationRepository(db),
  };
}
