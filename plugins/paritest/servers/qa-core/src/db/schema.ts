// Schema migrations, tracked with PRAGMA user_version. Never edit a shipped migration;
// append a new one instead.

export interface Migration {
  version: number;
  description: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    description: 'initial schema',
    sql: `
CREATE TABLE specs (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  version     INTEGER NOT NULL CHECK (version >= 1),
  hash        TEXT NOT NULL,
  yaml        TEXT NOT NULL,
  platforms   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(platforms)),
  tags        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags)),
  updated_at  TEXT NOT NULL
);

CREATE TABLE runs (
  id          TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL,
  mode        TEXT NOT NULL CHECK (mode IN ('agentic', 'replay', 'explore')),
  status      TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'running', 'finished', 'error')),
  spec_ids    TEXT NOT NULL CHECK (json_valid(spec_ids)),
  platforms   TEXT NOT NULL CHECK (json_valid(platforms)),
  finished_at TEXT
);

CREATE TABLE leases (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  platform    TEXT NOT NULL,
  device_id   TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  released_at TEXT
);
-- Device mutex: at most one active (unreleased) lease per device.
CREATE UNIQUE INDEX leases_active_device ON leases(device_id) WHERE released_at IS NULL;
CREATE INDEX leases_run ON leases(run_id);

CREATE TABLE targets (
  run_id    TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  spec_id   TEXT NOT NULL REFERENCES specs(id),
  platform  TEXT NOT NULL,
  device_id TEXT,
  status    TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'blocked', 'error')),
  PRIMARY KEY (run_id, spec_id, platform)
);

CREATE TABLE steps (
  id          INTEGER PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  spec_id     TEXT NOT NULL,
  platform    TEXT NOT NULL,
  step_id     TEXT NOT NULL,
  attempt     INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  action      TEXT,
  status      TEXT NOT NULL CHECK (status IN ('done', 'blocked', 'error', 'skipped')),
  started_at  TEXT NOT NULL,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  note        TEXT,
  UNIQUE (run_id, spec_id, platform, step_id, attempt)
);

CREATE TABLE evidence (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  spec_id    TEXT NOT NULL,
  platform   TEXT NOT NULL,
  step_id    TEXT,
  kind       TEXT NOT NULL CHECK (kind IN ('screenshot', 'a11y_tree', 'console', 'network', 'logcat', 'video', 'observation')),
  path       TEXT NOT NULL,
  sha256     TEXT NOT NULL,
  meta       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta)),
  created_at TEXT NOT NULL
);
CREATE INDEX evidence_target ON evidence(run_id, spec_id, platform, step_id);

CREATE TABLE observations (
  id               INTEGER PRIMARY KEY,
  run_id           TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  spec_id          TEXT NOT NULL,
  platform         TEXT NOT NULL,
  step_id          TEXT NOT NULL,
  key              TEXT NOT NULL,
  raw_value        TEXT,
  normalized_value TEXT,
  evidence_id      TEXT REFERENCES evidence(id),
  UNIQUE (run_id, spec_id, platform, key)
);

CREATE TABLE verdicts (
  id           INTEGER PRIMARY KEY,
  run_id       TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  spec_id      TEXT NOT NULL,
  platform     TEXT NOT NULL,
  assertion_id TEXT NOT NULL,
  verdict      TEXT NOT NULL CHECK (verdict IN ('pass', 'fail', 'inconclusive')),
  confidence   REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  reasoning    TEXT NOT NULL,
  -- No verdict without evidence, enforced in the database as well as in verdict_set.
  evidence_ids TEXT NOT NULL CHECK (json_valid(evidence_ids) AND json_type(evidence_ids) = 'array' AND json_array_length(evidence_ids) > 0),
  created_at   TEXT NOT NULL,
  UNIQUE (run_id, spec_id, platform, assertion_id)
);

CREATE TABLE diffs (
  id                 TEXT PRIMARY KEY,
  run_id             TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  spec_id            TEXT NOT NULL,
  key                TEXT NOT NULL,
  values_by_platform TEXT NOT NULL CHECK (json_valid(values_by_platform)),
  kind               TEXT NOT NULL,
  expected           INTEGER CHECK (expected IS NULL OR expected IN (0, 1)),
  analyst_note       TEXT
);

CREATE TABLE findings (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  category        TEXT NOT NULL CHECK (category IN ('product_bug', 'test_bug', 'environment', 'flaky')),
  severity        TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  title           TEXT NOT NULL,
  body_md         TEXT NOT NULL,
  linked_verdicts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(linked_verdicts)),
  linked_diffs    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(linked_diffs)),
  created_at      TEXT NOT NULL
);

CREATE TABLE flake_history (
  id          INTEGER PRIMARY KEY,
  spec_id     TEXT NOT NULL,
  platform    TEXT NOT NULL,
  step_id     TEXT,
  run_id      TEXT NOT NULL,
  outcome     TEXT NOT NULL CHECK (outcome IN ('pass', 'fail', 'flaky')),
  recorded_at TEXT NOT NULL
);
CREATE INDEX flake_history_key ON flake_history(spec_id, platform, step_id);
`,
  },
  {
    version: 2,
    description: 'spec version history, evidence ids on steps',
    sql: `
ALTER TABLE steps ADD COLUMN evidence_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(evidence_ids));

CREATE TABLE spec_versions (
  spec_id  TEXT NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
  version  INTEGER NOT NULL CHECK (version >= 1),
  hash     TEXT NOT NULL,
  yaml     TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  PRIMARY KEY (spec_id, version)
);
INSERT INTO spec_versions (spec_id, version, hash, yaml, saved_at)
  SELECT id, version, hash, yaml, updated_at FROM specs;
`,
  },
  {
    version: 3,
    description: 'parity diff details and analyst annotations',
    sql: `
ALTER TABLE diffs ADD COLUMN step_id TEXT;
ALTER TABLE diffs ADD COLUMN rule TEXT;
ALTER TABLE diffs ADD COLUMN reason TEXT;
ALTER TABLE diffs ADD COLUMN explanation TEXT NOT NULL DEFAULT '';
-- expected as decided by the spec's rules; diffs.expected may be overridden by the analyst.
ALTER TABLE diffs ADD COLUMN rule_expected INTEGER CHECK (rule_expected IS NULL OR rule_expected IN (0, 1));
ALTER TABLE diffs ADD COLUMN annotated_at TEXT;
CREATE INDEX diffs_run_spec ON diffs(run_id, spec_id);
CREATE INDEX verdicts_run ON verdicts(run_id, spec_id, platform);
`,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;
