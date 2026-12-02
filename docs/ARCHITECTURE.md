# paritest — Architecture

> A cross-platform, multi-agent QA plugin for Claude Code. A single platform-independent test spec runs on web, Android and iOS; an independent verifier agent evaluates the result based on evidence; cross-platform inconsistencies are shown in a single parity report.

---
## 1. Product definition

A single platform-independent test scenario (spec) is written. This scenario runs **in parallel on web, Android and iOS**. Separate agents verify the result **based on evidence**, extract the **inconsistencies between platforms (parity diff)**, and classify and report the failures.

### How it differs from existing tools

MCPs that drive devices already exist: Playwright MCP, mobile-mcp, Appium MCP, Maestro MCP. We do not rewrite them; we add the following on top of them:

1. **Platform-independent spec DSL.** Because the same step ids are valid on all three platforms, results can be aligned step by step.
2. **Role separation.** The agent that runs the test (runner) does not decide the outcome. The decision comes from a separate agent (the oracle) that sees only the evidence. This way no agent grades its own work.
3. **Parity diff.** Automatically finds cross-platform differences of the kind "the price is visible on Android but not on iOS", and filters out expected differences (store price, system dialog).
4. **"The LLM explores, code replays."** A successful agent run is exported as a Playwright `.spec.ts` or a Maestro `.yaml`. Regression runs are LLM-free and cheap; the LLM steps in only when a failure occurs.
5. **Subscription and purchase flows are first-class scenarios.** Sandbox purchase, restore and paywall parity ship as ready-made templates.

---

## 2. Layered architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│ L4  Entry points: skills (/paritest:qa, /paritest:doctor …)          │
├──────────────────────────────────────────────────────────────────────┤
│ L3  Orchestration: workflows/ (run.js, explore.js, regress.js)       │
│     → deterministic fan-out, phase management, device return via try/finally │
├──────────────────────────────────────────────────────────────────────┤
│ L2  Agents (agents/): planner · runners(web/android/ios) · oracle    │
│     parity-analyst · triage · healer · coordinator                   │
├──────────────────────────────────────────────────────────────────────┤
│ L1  qa-core MCP (ours): spec, run, device leasing, step/evidence     │
│     recording, verdict, parity diff, flake history, report, replay   │
│     export, import                                                   │
├──────────────────────────────────────────────────────────────────────┤
│ L0  Driver MCPs (off-the-shelf): Playwright MCP (web) · mobile-mcp   │
│     (Android/iOS sim) · Maestro CLI (replay, CI) · later an Appium/  │
│     BrowserStack adapter                                             │
├──────────────────────────────────────────────────────────────────────┤
│ Side layer: hooks (tracing, host guard, doctor) · CI templates       │
└──────────────────────────────────────────────────────────────────────┘
```

**Critical decision: drivers are not accessed directly but through qa-core's "driver gateway" (§5.0).** Claude Code starts an MCP server as a **single process** per session. Two web runners running in parallel share the same Playwright MCP process, that is, the same browser, and break each other's tabs. If the "active device" in mobile-mcp is global state, the Android and iOS runners collide in the same way. That is why runners do not see the driver MCPs directly. qa-core opens a separate driver subprocess for each device lease and routes calls to it.

**Core principle:** All state (run, step, evidence, verdict) is kept in qa-core. Agents do not pass long text to each other; they pass **ids** (`runId`, `specId`, `evidenceId`). This keeps the workflow script and the agents' contexts small, and everything can be audited afterwards.

---

## 3. Repo structure

The repo root will be a **marketplace**, and the plugin a subfolder. Reason: a `CLAUDE.md` at the plugin root is not loaded into context, and the validator warns about it. Development docs, the example app and the CI templates must stay outside the plugin.

```
paritest/                              # repo root = marketplace
├── .claude-plugin/
│   └── marketplace.json               # source: ./plugins/paritest
├── docs/ARCHITECTURE.md               # this document
├── plugins/paritest/                  # PLUGIN ROOT
│   ├── .claude-plugin/plugin.json
│   ├── .mcp.json
│   ├── agents/
│   │   ├── planner.md
│   │   ├── coordinator.md
│   │   ├── runners/web.md             # → paritest:runners:web
│   │   ├── runners/android.md
│   │   ├── runners/ios.md
│   │   ├── oracle.md
│   │   ├── parity-analyst.md
│   │   ├── triage.md
│   │   └── healer.md
│   ├── skills/
│   │   ├── qa/SKILL.md                # user entry point
│   │   ├── spec-authoring/SKILL.md    # DSL reference + examples
│   │   ├── platform-quirks/SKILL.md   # system dialogs, keyboard, WebView, Expo
│   │   ├── subscription-testing/SKILL.md
│   │   └── doctor/SKILL.md
│   ├── workflows/
│   │   ├── run.js                     # /paritest:run
│   │   ├── explore.js                 # /paritest:explore
│   │   └── regress.js                 # /paritest:regress
│   ├── hooks/hooks.json
│   ├── scripts/                       # doctor.mjs, notify-fail.mjs
│   ├── schema/spec.schema.json
│   └── servers/qa-core/               # TypeScript MCP server
│       ├── src/
│       │   ├── index.ts               # MCP stdio bootstrap
│       │   ├── tools/                 # spec.ts run.ts device.ts step.ts evidence.ts
│       │   │                          # verdict.ts parity.ts flake.ts report.ts export.ts import.ts
│       │   ├── db/                    # SQLite schema + migrations
│       │   ├── parity/                # alignment + normalization + diff
│       │   ├── compile/               # spec+trace → Playwright / Maestro
│       │   └── devices/               # adb, simctl, playwright detection + lease
│       ├── test/                      # vitest
│       └── dist/index.js              # esbuild single-file bundle (committed)
├── examples/
│   ├── demo-app/                      # Expo + react-native-web: one codebase, 3 platforms
│   └── specs/                         # login.yaml, paywall-monthly.yaml, onboarding.yaml
└── ci/github/
    ├── paritest-web.yml
    ├── paritest-android.yml
    └── paritest-ios.yml
```

**Example app:** Expo SDK 58 + react-native-web, package id `com.paritest.demo`, runs on web on port 8081 with `npm run web`. The account `qa@example.com` / `paritest123` is fully local; there are no network calls and no payment SDK. RN `testID` becomes `data-testid` on web (verified).

**Why Expo + react-native-web for the example app?** It gives web, Android and iOS from the same codebase with the same `testID`s. It is ideal for the parity demo, and the README video comes from it too.

---

## 4. Plugin manifest and MCP configuration

### `plugins/paritest/.claude-plugin/plugin.json`

```json
{
  "name": "paritest",
  "displayName": "Paritest",
  "version": "0.1.0",
  "description": "Multi-agent QA across web, Android and iOS with cross-platform parity diffing",
  "author": { "name": "Ayşenur Elif Abanoz", "url": "https://elifabanoz.com" },
  "repository": "https://github.com/elifabanoz/paritest",
  "license": "PolyForm-Noncommercial-1.0.0",
  "keywords": ["qa", "testing", "mobile", "playwright", "maestro", "multi-agent"],
  "userConfig": {
    "web_base_url":   { "type": "string", "title": "Web base URL", "description": "Address of the web app under test (e.g. http://localhost:8081)" },
    "allowed_hosts":  { "type": "string", "multiple": true, "title": "Allowed hosts", "description": "Hosts the agents may visit. Navigation outside them is blocked", "default": ["localhost", "127.0.0.1"] },
    "android_package":{ "type": "string", "title": "Android package", "description": "e.g. com.elif.petiki" },
    "ios_bundle_id":  { "type": "string", "title": "iOS bundle id", "description": "e.g. com.elif.petiki" },
    "browserstack_key": { "type": "string", "title": "BrowserStack access key", "description": "Optional, for cloud devices", "sensitive": true }
  }
}
```

### `plugins/paritest/.mcp.json`

```json
{
  "mcpServers": {
    "qa-core": {
      "command": "node",
      "args": ["${CLAUDE_PLUGIN_ROOT}/servers/qa-core/dist/index.js"],
      "env": {
        "PARITEST_PROJECT_DIR": "${CLAUDE_PROJECT_DIR}",
        "PARITEST_PLUGIN_DATA": "${CLAUDE_PLUGIN_DATA}",
        "PARITEST_ALLOWED_HOSTS": "${user_config.allowed_hosts}",
        "PARITEST_WEB_DRIVER": "@playwright/mcp@0.0.86",
        "PARITEST_MOBILE_DRIVER": "@mobilenext/mobile-mcp@1.0.20",
        "MOBILEMCP_DISABLE_TELEMETRY": "1"
      }
    }
  }
}
```

- The plugin's `.mcp.json` file contains **only qa-core**. The driver MCPs run as subprocesses of qa-core (§5.0). A user who wants to try Playwright MCP by hand can add it to their own settings separately, but the runners do not use it.
- Driver versions must not be `@latest`; they must be **pinned**. If a driver's tool names change, the runners break. The single source of the pins is `plugins/paritest/drivers.json` (packages, Playwright browser revisions and the driver tools paritest uses); qa-core and `doctor` read it, and a test checks that it matches `.mcp.json`.
- **Driver installation and startup:** The pinned package is installed **lazily**, once, on the first lease, with `npm install` under `${CLAUDE_PLUGIN_DATA}/drivers/<scope>__<name>@<version>/`. The installation is first done in a staging folder and then moved into place; an interrupted installation does not leave a broken folder behind. Concurrent leases in the same process share a single installation; different processes (two Claude Code sessions) are serialized with an atomic `mkdir` lock, and an abandoned lock is taken over after 15 minutes. If the installed version does not match the pin, it is reinstalled. The entry file is resolved from the package's `package.json` → `bin` field and started directly with `node <bin>` (startup ~0.45 s, clean shutdown). If the plugin data folder does not exist or the installation fails (e.g. no internet), this is logged and it falls back to `npx -y <pin>` (`npx.cmd` on Windows).
- **Browsers:** If the Playwright browser the profile needs (`chromium`, `webkit`, `firefox`) is not present at the pinned revision, it is downloaded on first use with the `install-browser` command of the same pinned driver, under the lock. A failed download is retried twice (after 5 s and 15 s). To count as installed, Playwright's `INSTALLATION_COMPLETE` marker is required. If a lease still cannot start, the coordinator tries it once more and then lists its targets as `unavailable`; the other platforms run on, and triage records why the missing column is empty. Chromium is installed with `--no-shell`: Playwright MCP runs full Chromium even headless (verified in M6: with only the headless shell it fails with "chrome-for-testing is not installed"), and replays use `channel: 'chromium'`, so the ~290 MB headless shell is never needed. System browsers (`chrome`, `msedge`) are not downloaded; `doctor` reports them.
- **Shutdown:** In `node` mode, a graceful shutdown (stdin EOF, Playwright closes the browser) is tried first; if the process is still alive after 3 s, the tree is killed with `taskkill /T /F`. In `npx` mode, because `cmd.exe` does not exit on stdin EOF and the tree gets detached when its parent dies, the tree is killed **before** closing. `taskkill` is never sent to a dead PID (the PID may have been reused). The E2E test verifies in both modes that no subprocess is alive after release.
- `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}` and `${CLAUDE_PROJECT_DIR}` are resolved in the plugin `.mcp.json` file inside `command`, `args` and `env`, and are also passed to the server process as env variables (verified). The working directory (cwd) of the stdio server is not documented; qa-core resolves the project folder in the order `PARITEST_PROJECT_DIR` → `CLAUDE_PROJECT_DIR` → `process.cwd()` and logs which one it used to stderr.
- The format in which a `userConfig` value with `multiple: true` (`allowed_hosts`) is written to the env variable (a JSON array or comma-separated) is not documented. qa-core accepts both; the actual format is measured in M1.
- `mobile-mcp` telemetry (PostHog) is on by default; it is turned off with `MOBILEMCP_DISABLE_TELEMETRY=1`.
- The names of the plugin's MCP tools take the form `mcp__plugin_paritest_<server>__<tool>`, e.g. `mcp__plugin_paritest_qa-core__step_record` (characters other than `A-Z a-z 0-9 _ -` become `_`). These names are used verbatim in the agents' `tools:` lists, in hook matchers and in permission rules. In `userConfig` fields, `type`, `title` and `description` are required.

---

## 5. qa-core MCP server

**Technology:** TypeScript, `@modelcontextprotocol/sdk`, Node's built-in `node:sqlite` module, `zod`, `yaml`, `ajv`. For distribution, a single-file bundle built with esbuild is committed; there is no build step on the user's side.

**Why `node:sqlite` and not `better-sqlite3`:** `better-sqlite3` is a native (`.node`) module. It cannot be bundled into a single file, and it needs a binary compiled for the user's Node version and operating system. `node:sqlite` is built into Node; there is no native dependency.

- **Requirement:** Node `>=22.13` (`node:sqlite` is available without a flag from this version on). It is declared with `engines` in `package.json`; `doctor` checks the Node version and shows an upgrade command if it is too old. qa-core also checks it at startup and exits with a clear error.
- **Experimental warning:** In Node 22, loading `node:sqlite` prints an `ExperimentalWarning`. qa-core silences only this warning (type `ExperimentalWarning` with a SQLite message); it does not touch other warnings. To do this, the module is loaded lazily after the filter is installed.
- **Concurrency:** When the connection is opened, `journal_mode=WAL`, `busy_timeout=5000` and `foreign_keys=ON` are set. Writes are done inside `BEGIN IMMEDIATE` transactions; parallel runners can write at the same time.
- **Repository layer:** Tools do not see SQL. `db/driver.ts` provides a small `SqlDatabase` interface (`exec`, `run`, `get`, `all`, `transaction`), and `db/repositories.ts` works on top of it. If the SQLite driver changes, only `driver.ts` changes.
- **Schema version:** Migrations are tracked with `PRAGMA user_version`.

**Storage:** The `.paritest/` folder under the project. Adding it to `.gitignore` is recommended.

```
.paritest/
├── paritest.db                # SQLite
├── config.yaml                # project settings (see §5.3)
├── specs/*.yaml               # specs can also live here (committing them to git is recommended)
└── runs/<runId>/
    ├── evidence/<evidenceId>.{png,json,txt}
    ├── trace.jsonl            # raw tool calls written by the hook
    ├── replay/{web.spec.ts, android.yaml, ios.yaml}
    └── report.{md,html,junit.xml}
```

### 5.0 Driver gateway (the foundation of parallelism and traceability)

In addition to being an MCP **server**, qa-core is also a **client** of the driver MCPs (`@modelcontextprotocol/sdk` Client + stdio transport).

```
runner agent ──driver_call(leaseId, tool, args)──▶ qa-core
                                                     │  lease → subprocess table
                                                     ├─▶ playwright-mcp #1 (--isolated)  ← web lease A
                                                     ├─▶ playwright-mcp #2 (--isolated)  ← web lease B
                                                     ├─▶ mobile-mcp #1 (emulator-5554)   ← android lease
                                                     └─▶ mobile-mcp #2 (iOS sim, CI)     ← ios lease
```

- The `device_lease` call starts the corresponding driver subprocess, pins the device to that process on mobile, and returns a `leaseId`. `device_release` shuts the subprocess down. When the TTL expires, qa-core cleans up the subprocess itself.
- **`driver_tools(leaseId)`** returns the subprocess's tool list and schemas. The runner starts its work by reading this, so the prompts do not break even if the tool names in the driver change.
- **`driver_call(leaseId, tool, args)`** forwards the call to the corresponding subprocess and returns the result. While doing so, it does three things itself:
  - **Tracing:** It records every call in the `trace.jsonl` file with `leaseId`, `specId` and `stepId`. That is why a separate trace hook is not needed. In parallel runs, which call belongs to whom does not get mixed up either.
  - **Security:** For navigation calls, it checks the target URL against the `allowedHosts` list and rejects the call if the URL is outside the list.
  - **Evidence:** For calls that return a screenshot or a snapshot, it automatically adds the result to the `evidence` table.
- **Playwright driver (pin `@playwright/mcp@0.0.86`, verified):** Per lease, `node <bin> --isolated --headless --browser <profile> --output-dir <run>/driver/<leaseId> --snapshot-mode none --caps testing` is started (fallback: `npx -y @playwright/mcp@0.0.86 …`); the working directory is also the lease folder. Startup takes ~0.45 s with `node` and ~2–2.5 s with `npx.cmd`; ~100 MB when idle, ~600 MB with Chrome after the first page.
- **Element targeting:** Playwright MCP's `target` argument accepts a locator directly, in addition to a snapshot ref (`e7`). The runner converts the spec target by priority: `testId` → `getByTestId('…')`, `accessibilityLabel` → `getByLabel('…')`, `role+name` → `getByRole('…', { name })`, `text` → `getByText('…')`. The snapshot does not show `data-testid`; waiting and reading are done with `browser_evaluate`.
- **Evidence and context cost:** `browser_take_screenshot` returns the image as base64; the gateway records it as evidence and returns a short note to the runner instead of the image (the runner does not make visual decisions; the oracle reads the image from the evidence). The `filename` argument is removed, because if it is given, the image does not come back in the response.
- **Browser channels:** `web` / `web:desktop-chrome` use the installed Google Chrome. `web:pixel-chrome` also uses installed Chrome when it is present (same Blink engine as Chromium, nothing to download; on a clean machine the Chromium download was the slowest part of the first demo run, 102 s), and falls back to Playwright Chromium otherwise. qa-core finds Chrome exactly where Playwright looks for its `chrome` channel (`src/driver/chrome.ts`, mirrored in `doctor`), logs the fallback, and replays pass `PARITEST_NO_CHROME` so the generated config picks `channel: 'chromium'`. `web:iphone-webkit` uses Playwright WebKit, downloaded on first use (~63 MB).
- **Extra defense (not used):** `--allowed-origins` is not used, because it also blocks the app's third-party resources (CDN, fonts) and its own help text says it "is not a security boundary"; the host guard lives in the gateway. A redirect to an external host after a click is not caught by this guard; it will be handled in M2 with a `browser_tabs`/URL check.
- **Android driver (M3.5):** each Android lease starts the pinned `@mobilenext/mobile-mcp` (installed under plugin data like the web driver, npx fallback) with `ANDROID_HOME` from the environment or the per-OS default SDK folder, and with `MOBILEMCP_LEGACY_ROBOT=1`: the adb + uiautomator robot names devices by adb serial (`emulator-5554`), the same ids `device_list` and the lease mutex use, whereas the default mobilecli robot names emulators by AVD name. `device_lease` for `android` picks the first attached device without an active lease unless a `deviceId` is given. The gateway pins every `mobile_*` call's `device` argument to the leased device and refuses the cloud-device tools (`mobile_login_to_cloud_provider`, `mobile_*_remote_device*`). Elements are listed as `@eN Type text="…" label="…" id="<resource-id>" at=x,y size=WxH`; runners act through the `@eN` refs. Verified on the demo's release APK (RN 0.88, API 35 emulator): React Native `testID` becomes the exact `resource-id` (no package prefix) and `accessibilityLabel` becomes `content-desc`.
- **Demo APK:** `.github/workflows/demo-android-apk.yml` builds the demo as a standalone release APK (JS bundled, debug-signed, x86_64 + arm64) on a Linux runner; a local Gradle build of RN 0.88 needs 5 GB+ of disk. `adb install -r app-release.apk` puts it on an emulator.
- **Device pinning:** In the pinned version `mobile-mcp@1.0.20`, the device is not global state; every tool call takes a required `device` parameter. The gateway **overwrites** this parameter with the lease's `deviceId`, so a runner cannot accidentally drive another device. A separate process per lease is still kept (isolation, crash boundary, trace mapping).
- **Trade-off:** The runner uses the driver tools not as typed MCP tools but through a generic `driver_call`. This is some loss of ergonomics. The `driver_tools` output and the "frequently used calls" table in the `platform-quirks` skill compensate for it.

### 5.1 Data model (SQLite)

| Table | Fields (summary) |
|---|---|
| `specs` | id, title, version, hash (sha256 of the canonical JSON; it stays the same even if formatting and key order change), yaml, platforms, tags, updated_at |
| `runs` | id, created_at, mode (`agentic` / `replay` / `explore`), status (`created` / `running` / `finished` / `error`), spec_ids, platforms, finished_at |
| `leases` | id, device_id, platform, run_id, acquired_at, expires_at, released_at. **Mutex at the DB level:** a partial unique index on `device_id` for rows where `released_at IS NULL` |
| `targets` | run_id, spec_id, platform, device_id, status (`queued` / `running` / `completed` / `blocked` / `error`) |
| `steps` | run_id, spec_id, platform, step_id, attempt, action, status, started_at, duration_ms, note |
| `evidence` | id, run_id, spec_id, platform, step_id, kind (`screenshot` / `a11y_tree` / `console` / `network` / `logcat` / `video` / `observation`), path, sha256, meta |
| `observations` | run_id, spec_id, platform, step_id, key, raw_value, normalized_value, evidence_id |
| `verdicts` | run_id, spec_id, platform, assertion_id, verdict (`pass` / `fail` / `inconclusive`), confidence, reasoning, evidence_ids. **`CHECK (json_array_length(evidence_ids) > 0)`**: a verdict without evidence cannot be written at the DB level either |
| `diffs` | run_id, spec_id, key, values_by_platform (json), kind, expected (bool), analyst_note |
| `findings` | id, run_id, category, severity, title, body_md, linked_verdicts, linked_diffs |
| `flake_history` | spec_id, platform, step_id, run_id, outcome |

### 5.2 Tool list

**Spec**
- `spec_list(tags?)`, `spec_get(id)`
- `spec_validate(yaml)`: JSON Schema and semantic checks (are the step ids unique, are the `observe` keys used in parity).
- `spec_save(yaml | path)`: validates first, then versions. Identical content returns `unchanged`; if the content changed, `version` must be incremented, and the history is kept in the `spec_versions` table. `path` is read only from inside the project folder. `spec_validate` also accepts `path`.

**Run and device**
- `run_create(specIds, platforms, mode = agentic)` → `{ runId, runDir, targets[], skipped[] }`: opens a `queued` target for every (spec × platform) the spec supports. If the spec says bare `web`, it covers the `web:*` profiles. Unsupported combinations are returned in `skipped`; if there is no target at all or there is an unknown spec id, it returns an error. `runId` sorts by time: `run_YYYYMMDD-HHMMSS_xxxxxx`.
- `device_list(platform?)`: adb devices and emulators, Playwright browsers, and (on macOS) the simctl list.
- `device_lease(runId, platform, deviceId?, ttlSec)` / `device_release(leaseId)`: **mutex.** Two agents cannot drive the same emulator at the same time. Leasing also starts the driver subprocess dedicated to that lease (§5.0).
- `driver_tools(leaseId)`, `driver_call(leaseId, tool, args, { specId, stepId })`: the driver gateway. `driver_capture(leaseId, specId, stepId, phase, screenshot?, tree?)` takes the screenshot and the accessibility tree (web: `browser_take_screenshot` + `browser_snapshot`; Android: `mobile_take_screenshot` + `mobile_list_elements_on_screen`) in one call and stores both as evidence, so a runner spends one model turn per capture instead of two (M6: added to cut runner tokens).
- `run_status(runId)`, `run_finish(runId)`: finishing a run also releases its active leases and **computes its parity diffs** (deterministic, so replay runs get a parity report without an analyst; analyst annotations survive the recompute).

**Recording (used by the runners)**
- `step_record(runId, specId, platform, stepId, action, status, note, evidenceIds[])`: `done` requires at least one piece of evidence; the evidence must belong to the same target. The attempt number increments automatically. The target status is derived from the last attempt of each step (if a step with `on_fail: stop` is `blocked`/`error`, so is the target; if all are `done`/`skipped`, it is `completed`).
- `evidence_attach(runId, specId, platform, stepId, kind, path | inlineText)`: copies the file into the run folder, hashes it and returns an `evidenceId`. `path` is accepted only from inside the project folder.
- `observe(runId, specId, platform, stepId, key, rawValue, evidenceId)`: records and normalizes the values in the spec's `observe` field (price, date, whitespace, upper/lower case, locale).

**Decision (used by the oracle and the analyst)** — implemented in M3
- `evidence_list(runId, specId, platform, stepIds?)`: the oracle's only source of information. Returns step statuses, observations and evidence (text evidence inline, screenshots by absolute path); **runner notes are deliberately not returned**.
- `verdict_set(..., verdict, confidence, reasoning, evidenceIds[])`: **rejected if `evidenceIds` is empty.** A `pass` cannot be given without evidence. The evidence must belong to the same target, and at least one item must come from the assertion's `evidence_from` steps. If the same assertion is evaluated again, the verdict is updated.
- `parity_diff(runId, specId?)`: aligns steps by step id, extracts differences in normalized observations and step statuses, and applies the spec's `expected_differences` rules. Rules: `may_differ`, `may_be_absent`, `same_currency`, `same_currency_and_tier` (currency and period are the same, the amount may differ), `case_insensitive`, `whitespace_insensitive`. Platforms outside a rule's `platforms` scope must be the same among themselves; bare `web` covers all web profiles. Diffs are stored with deterministic ids (`df_` + hash(run, spec, key)); on recomputation, analyst notes are kept and diffs that disappear are deleted. Each diff carries a one-sentence explanation for the report.
- `diff_annotate(diffId, expected, note)`: the analyst's decision overrides the spec rule for that diff.
- **Observation type `visibility`** (M3): `visible` / `clipped` (drawn but does not fit the page width) / `hidden` / `absent`. `presence` looks only at present/absent; `visibility` catches a control that overflows on mobile.

**Triage, flake, report, export, import**
- `flake_score(specId, platform, stepId?)`: pass, fail and flaky counts and rates over the recent replay history, and the steps seen flaking. Every `replay_run` outcome is recorded in `flake_history`.
- `finding_create(runId, category, severity, title, bodyMd, linkedVerdicts[], linkedDiffs[])`: a triaged finding (`product_bug`, `test_bug`, `environment`, `flaky`); findings are listed first in both reports, most severe first.
- `report_render(runId, format: md | html)` (junit in M4): **html** is a single file; screenshots are embedded. Rows are steps, columns are platforms, and cells are that step's `after` screenshot (portrait phone screenshots are cropped from the top; clicking opens the full image). A cell with a real diff gets an amber (`#f5b83d`, the icon's accent) border and a one-sentence explanation; red is kept for failed assertions and blocked targets. The border goes to the platforms whose value is **broken** (absent < hidden < clipped < value): even when the defect is in the majority (a button overflowing on two phones), the correct cells are marked; in a pure value diff, the minority is marked. Every piece of text coming from the app is HTML-escaped.
- `replay_export(runId, specId, platform, baseUrl?, appId?)`: compiles the spec into a Playwright `.spec.ts` (web profiles, with a generated `playwright.config.ts` whose projects mirror the profiles) or a Maestro flow (android). **The spec is the source**: actions, values and expectations come from it, so replays use stable testId locators and real input values (traces mask passwords); the trace only supplies the locator for steps without a spec target and the base URL. Every step becomes a `test.step` that ends with a `paritest:after:<step>` screenshot; observations travel as `paritest:observe:<key>` annotations. Maestro cannot report values, so each step ends with a `paritest-after-<step>` screenshot and observed values are not replayed on mobile. Files go to the run folder and to `.paritest/replay/<web|android>/` (the stable place regress uses; worth committing). The run workflow exports a replay for every completed target in its Report phase.
- `replay_run(runId, platform, specIds?, baseUrl?, deviceId?, retryFailed = true)` (M4, replaces "an agent runs the replays with Bash"): **qa-core itself** runs the replays, so a regression run needs no LLM. Web: the pinned `@playwright/test` (same `playwright-core` as the web driver, so the same browsers; installed under plugin data like the drivers) with `NODE_PATH` pointing at it. Android: the Maestro CLI (`~/.maestro/bin`) on the given device, holding the device mutex for the duration. Results are imported as steps, screenshots and observations. A failed target gets **one** more attempt; failed-then-passed with nothing changed is **flaky**. Every outcome goes to `flake_history`.
- `run_import(runId, platform, format: playwright-json | maestro, reportPath, specId?, junitPath?)`: **adds results produced elsewhere (CI) to a run**: a Playwright JSON report, or a Maestro output folder with the `paritest-after-<step>` screenshots plus an optional JUnit file. Steps with a screenshot are done; the first step without one failed with the JUnit message (missing element or failed wait = `blocked`). This is how iOS enters the parity diff.

### 5.3 Project configuration: `.paritest/config.yaml`

```yaml
app:
  web:     { baseUrl: "http://localhost:8081" }
  android: { package: "com.elif.demo", launchActivity: ".MainActivity" }
  ios:     { bundleId: "com.elif.demo" }
testability:
  selectorPriority: [testId, accessibilityLabel, role+name, text]   # text is the last resort
  testIdConvention: "kebab-case; RN testID → iOS accessibilityIdentifier / Android resource-id / web data-testid"
safety:
  allowedHosts: ["localhost", "127.0.0.1", "staging.example.com"]
  forbidRealPayments: true
budgets:
  runnerMaxTurns: 80
  maxAgentsPerRun: 30
```

---

## 6. Test spec DSL

A spec is written **at the intent level**: "Tap the Go Premium button". Hints for the target (`testId`, text) are given, and platform-specific notes go under `platform_overrides`. Step ids are the same on all three platforms, and parity alignment is done with these ids.

```yaml
id: paywall-monthly-purchase
title: Monthly subscription purchase
version: 1
platforms: [web, android, ios]
tags: [subscription, smoke]

preconditions:
  fresh_install: true
  user: { kind: new, email: "qa+{{run_id}}@example.com" }   # isolated user per run
  setup_api:                                                # optional: calls that prepare the backend
    - { method: POST, url: "{{web.baseUrl}}/__test__/reset", body: { email: "{{user.email}}" } }

steps:
  - id: open-paywall
    intent: "Tap the 'Go Premium' button on the home screen"
    target: { testId: "upgrade-button", text: "Go Premium" }
    expect:
      - visible: { testId: "paywall" }
        timeout_ms: 8000

  - id: read-plans
    intent: "Read the plan details on the paywall"
    observe:
      monthly_price:  { testId: "plan-monthly-price", type: price }
      trial_text:     { testId: "plan-monthly-trial", type: text }
      restore_button: { testId: "restore-purchases", type: presence }

  - id: purchase
    intent: "Select the monthly plan and complete the purchase"
    target: { testId: "plan-monthly" }
    platform_overrides:
      ios:     { note: "The StoreKit sandbox confirmation sheet appears; press Subscribe/Confirm" }
      android: { note: "Google Play test payment dialog; a license test user is required" }
      web:     { note: "The payment provider's test mode and a published test card" }
    expect:
      - visible: { testId: "premium-badge" }
        timeout_ms: 20000
    on_fail: stop            # stop | continue

assertions:
  - id: entitlement-active
    check: "After the purchase, the premium feature screen can be opened"
    evidence_from: [purchase]

parity:
  compare: [monthly_price, trial_text, restore_button, status]
  expected_differences:
    - key: monthly_price
      rule: same_currency_and_tier     # the store price may change; the currency and tier must be the same
      reason: "Store prices can differ by country/platform"
    - key: restore_button
      platforms: [web]
      rule: may_be_absent
      reason: "On web, the restore flow goes through the account"
```

The schema is kept in the `schema/spec.schema.json` file, and the `spec-authoring` skill references it. There must be at least three examples under `examples/specs/`: login, onboarding, paywall.

---

## 7. Agents

Frontmatter fields supported in plugin agents: `name`, `description`, `model`, `effort`, `maxTurns`, `autoCompactWindow`, `tools`, `disallowedTools`, `skills`, `memory`, `background`, `omitClaudeMd`, `isolation`, `color`. **`hooks`, `mcpServers`, `permissionMode` and `initialPrompt` are ignored in plugin agents.** They must be defined at the plugin level.

- **Naming:** Subfolders are supported, and the folder name becomes part of the namespace: `agents/runners/android.md` → `paritest:runners:android`. The `name` in the frontmatter sets only the last segment and cannot contain `:`. One of the docs treats `name` as required, the other falls back to the file name; so every agent file states `name` explicitly.
- **`tools:` and wildcards:** The `mcp__<server>__*` form is supported (e.g. `mcp__plugin_paritest_qa-core__*`). Still, for the principle of least privilege, tools are listed one by one in the agents.

| Agent | Model | Task | Tools it can access | Output (schema) |
|---|---|---|---|---|
| `planner` | opus | Writes specs from a feature description, a PRD, a screen or source code. Scans the `testID`s and routes in the repo. | Read, Grep, Glob, `spec_validate`, `spec_save`, `spec_list` | `{ specIds[] }` |
| `coordinator` | haiku | Bookkeeping: opening runs, leasing and returning devices, generating reports. | qa-core: `run_*`, `device_*`, `report_render`, `replay_export` | `{ runId, leases[] }` |
| `runners:web` | sonnet | Runs a single spec in a single browser and records every step and piece of evidence. | qa-core: `driver_tools`, `driver_call`, `driver_capture`, `spec_get`, `step_record`, `evidence_attach`, `observe` | `{ status, stepsRecorded, blockers[] }` |
| `runners:android` | sonnet | Does the same on an emulator or device (mobile-mcp behind the gateway). | the same qa-core tools | the same |
| `runners:ios` | sonnet | Does the same on the iOS simulator (only on macOS or in CI). | the same qa-core tools | the same |
| `oracle` | opus | Evaluates assertions **by looking only at the evidence**. Opens screenshots with Read. | Read, `spec_get`, `evidence` reads, `verdict_set` | `{ verdicts[] }` |
| `parity-analyst` | opus | Separates real defects from expected differences in the `parity_diff` output. | `parity_diff`, `diff_annotate`, Read | `{ realDiffs[], expectedDiffs[] }` |
| `triage` | opus | Classifies the failure: product bug, test bug, environment issue or flaky. If needed, re-runs it with replay and writes a bug report. | qa-core reads, `flake_score`, `finding_create`, Bash (for replay) | `{ category, severity, reproSteps, bugReportMd }` |
| `healer` | sonnet | **Proposes a patch** for a spec that broke because a selector or flow changed; does not apply it itself. | `spec_get`, `spec_validate`, Read | `{ patch (unified diff), rationale }` |

### Hard rules (included in every agent's prompt)

- **The runner does not give verdicts.** It records only "I could / could not perform the step". Before and after every action, it attaches screenshot and a11y tree evidence.
- If a step cannot be performed in 3 attempts, it is recorded as `blocked`, and the run stops or continues according to the spec's `on_fail` rule.
- **The oracle does not see the runner's narrative.** It is given only the spec, the assertions and the evidence ids. If the evidence is insufficient, the answer is `inconclusive`; a `pass` is not given on a guess.
- No agent goes outside `allowedHosts` or makes real payments; agents use only sandbox and test mode.
- System dialogs (permissions, notification permission, iOS alerts) are handled according to the table in the `platform-quirks` skill.

### Example agent file: `agents/runners/android.md`

```markdown
---
name: android
description: Executes exactly one paritest spec on a leased Android device via mobile-mcp and records every step, observation and piece of evidence in qa-core. Never judges pass/fail. Use only inside paritest runs.
model: sonnet
maxTurns: 80
tools: Read, mcp__plugin_paritest_qa-core__spec_get, mcp__plugin_paritest_qa-core__driver_tools, mcp__plugin_paritest_qa-core__driver_call, mcp__plugin_paritest_qa-core__step_record, mcp__plugin_paritest_qa-core__evidence_attach, mcp__plugin_paritest_qa-core__observe
---
You are the Android runner for paritest. Input: runId, specId, leaseId.
0. driver_tools(leaseId) — learn the exact driver tool names and schemas for this lease.
1. spec_get(specId). Launch the app via driver_call (fresh install if preconditions say so).
2. For each step, in order:
   - capture screenshot + accessibility tree via driver_call (auto-attached as evidence, kind=before)
   - resolve the target with selector priority testId > accessibilityLabel > role+name > text
   - perform the action via driver_call(..., { specId, stepId }); capture evidence (kind=after);
     for every `observe` key call observe(...)
   - step_record(status=done|blocked|error, evidenceIds=[...])
3. Do NOT decide whether assertions pass. Do NOT summarise screenshots as "looks correct".
4. Return JSON: { status, stepsRecorded, blockers[] }.
```

Because the runners see only qa-core tools, the `tools:` list stays short and fixed, and no wildcard is needed.

> **Not verified:** It is not documented whether a plugin agent's `skills:` list should refer to a skill of the same plugin by its plain name (`platform-quirks`) or by its namespaced name (`paritest:platform-quirks`); a skill that cannot be found is silently skipped and written to the debug log. This will be tried in M1 with the debug log and recorded here. Until then, the `skills:` field is not used in the agent files.

---

## 8. Orchestration: workflows

Workflows are JS scripts in the plugin's `workflows/` folder (the plugin format supports this folder; the `workflows` field in `plugin.json` replaces the default scan). The script whose `meta.name` value is `run` runs as `/paritest:run`. The functions `agent()`, `pipeline()`, `parallel()`, `phase()`, `log()`, `workflow()` and the globals `args`, `budget` are available.

**`agent(prompt, opts)` options (verified):** `label`, `phase`, `schema`, `model`, `effort`, `isolation: 'worktree'`, `agentType`. A plugin agent is selected with `agentType: 'paritest:runners:web'` (the same registry as the Agent tool). If `schema` is given, the return value is a validated object; if the agent is skipped or dies, it returns `null`. The stages of `pipeline(items, ...stages)` receive `(prevResult, originalItem, index)`, accept async functions, and there is no barrier between stages. Inside a pipeline, `opts.phase` is used instead of the global `phase()`.

Constraints to be aware of:

- No input can be taken from the user during execution.
- The script is plain JavaScript (not TypeScript). It cannot access the file system, the shell or Node.js APIs. The agents do this work.
- `Date.now()`, `Math.random()` and `new Date()` without arguments throw an error (they break resume).
- `meta` must be a pure literal; the `meta.phases` titles match the `phase()` calls one to one.
- The number of concurrent agents is limited to `min(16, CPU count - 2)`; the rest wait in a queue. At most 1000 agents per workflow, and at most 4096 items per `parallel()`/`pipeline()`.
- As permission rules, `Workflow` (all) and `Workflow(<name>)` are documented. For plugin workflows, the namespaced form **works** (verified in M2): `Workflow(paritest:run)` in the `allowed-tools` field of the `/paritest:qa` skill allowed the `Workflow({ name: "paritest:run" })` call in a `claude -p` session without a permission prompt or a denial. The agents a workflow starts get the starting skill's `allowed-tools` and nothing more (verified in M6: with only the coordinator's tools listed, runner, oracle, parity and triage calls were refused in a session that cannot prompt). So `/paritest:qa` and `/paritest:demo` allow `mcp__plugin_paritest_qa-core__*`.

That is why values such as timestamps or ids either come in through `args` or are obtained from qa-core (through the coordinator agent).

### `workflows/run.js` — the form implemented in v0.1 (M2–M3)

In v0.1 the workflow has five phases: **Setup → Execute → Verify → Parity → Report** (triage arrives in M4). Arguments: `{ specs: [path | id], platforms?: [...], baseUrl, maxParallel? }`.

- **Setup** (`paritest:coordinator`): saves the specs, opens the run and takes **a separate lease for each target (spec × platform)**. Each spec starts in a clean, isolated browser.
- **Execute** (`paritest:runners:web`): one runner per lease. Targets run in parallel, but at most `maxParallel` at a time. Without `args.maxParallel`, qa-core's `run_create` chooses it from the free memory (`parallel: { max, freeMemoryGb, reason }`, which the script cannot read itself): **6** when at least 3.2 GB is free, the measured working set of six browsers (~0.3–0.65 GB each, PLAN §3.7), else **4**; the workflow logs the value and the reason. With 2 specs × 3 web profiles, 6 removes the second wave that cost the first clean demo run ~45 s. The script limits this with a small barrier-free `mapLimit`. A runner that dies or returns `null` is marked `error`; the error is caught and the flow continues.
- **Verify** (`paritest:oracle`): one oracle per target, started as soon as that target's runner finishes (no barrier). It gets ids only, never the runner's result or blockers.
- **Parity** (`paritest:parity-analyst`): one analyst per spec that ran on two or more platforms, after all of that spec's targets are done (this is the one barrier: the comparison needs every platform).
- **Triage** (`paritest:triage`, M4): one agent per spec that has a failed or inconclusive verdict, a target that did not complete, or a real diff; it records findings.
- Targets that share one lease (one Android device) run one after another; different leases run in parallel (M3.5).
- **Report** (`paritest:coordinator`): always runs. Exports an LLM-free replay for every completed target, releases the leases, calls `run_finish` (which also closes every lease still open in the run, so a crashed runner does not leave a browser behind) and generates the md and html reports.
- The script's logic is exercised in a unit test with fake `agent()`, `phase()`, `log()` and `parallel()` (`test/workflow-run.test.ts`): flow order, the concurrency limit, that the oracle receives ids only, parity only for multi-platform specs, the report still being generated when a runner fails, invalid arguments.

The skeleton below was the original target form; the implemented script follows it, with the differences listed above.

### `workflows/run.js` (target skeleton)


```javascript
export const meta = {
  name: 'run',
  description: 'Run paritest specs on web/Android/iOS in parallel, verify with an independent oracle, diff across platforms, triage failures, render a report',
  phases: [
    { title: 'Plan' }, { title: 'Setup' }, { title: 'Execute' }, { title: 'Verify' },
    { title: 'Parity' }, { title: 'Triage' }, { title: 'Report' },
  ],
}

const platforms = args?.platforms ?? ['web', 'android']
const A = (t) => `paritest:${t}`

const runnerSchema = { type: 'object', required: ['status', 'stepsRecorded'],
  properties: { status: { enum: ['completed', 'blocked', 'error'] }, stepsRecorded: { type: 'integer' }, blockers: { type: 'array', items: { type: 'string' } } } }

// 1) PLAN
phase('Plan')
let specIds = args?.specs
if (!specIds?.length) {
  const plan = await agent(`Write paritest specs for this feature and save them via qa-core: ${args.feature}`, {
    agentType: A('planner'),
    schema: { type: 'object', required: ['specIds'], properties: { specIds: { type: 'array', items: { type: 'string' } } } },
  })
  specIds = plan.specIds
}

// 2) SETUP
phase('Setup')
const setup = await agent(
  `Create a run (mode=agentic) for specs ${JSON.stringify(specIds)} on ${platforms.join(',')}. Lease one device per platform. Return runId and leases.`,
  { agentType: A('coordinator'), schema: { type: 'object', required: ['runId', 'leases'], properties: {
      runId: { type: 'string' },
      leases: { type: 'array', items: { type: 'object', required: ['leaseId', 'platform', 'deviceId'],
        properties: { leaseId: { type: 'string' }, platform: { type: 'string' }, deviceId: { type: 'string' } } } } } } })

try {
  // 3) EXECUTE: platforms in parallel; specs on the same device run sequentially (lease mutex)
  phase('Execute')
  await pipeline(setup.leases, async (lease) => {
    const out = []
    for (const specId of specIds) {
      out.push(await agent(
        `runId=${setup.runId} specId=${specId} leaseId=${lease.leaseId}. Execute the spec through driver_call and record everything in qa-core.`,
        { agentType: A(`runners:${lease.platform}`), label: `${lease.platform}:${specId}`, phase: 'Execute', schema: runnerSchema }))
    }
    return out
  })

  // 4) VERIFY: an independent oracle for each (spec × platform)
  phase('Verify')
  const pairs = specIds.flatMap(s => setup.leases.map(l => ({ specId: s, platform: l.platform })))
  await pipeline(pairs, p => agent(
    `runId=${setup.runId} specId=${p.specId} platform=${p.platform}. Judge every assertion strictly from evidence; set verdicts via verdict_set.`,
    { agentType: A('oracle'), label: `verify ${p.platform}:${p.specId}`, phase: 'Verify',
      schema: { type: 'object', required: ['verdicts'], properties: { verdicts: { type: 'array' } } } }))

  // 5) PARITY (if there are at least 2 platforms)
  phase('Parity')
  if (setup.leases.length > 1) {
    await pipeline(specIds, s => agent(
      `runId=${setup.runId} specId=${s}. Call parity_diff, separate real defects from expected platform differences, annotate each diff.`,
      { agentType: A('parity-analyst'), label: `parity ${s}`, phase: 'Parity' }))
  }

  // 6) TRIAGE: only fail / blocked / real diffs
  phase('Triage')
  const failures = await agent(`runId=${setup.runId}. List failing verdicts, blocked targets and real diffs as JSON.`,
    { agentType: A('coordinator'), schema: { type: 'object', required: ['items'], properties: { items: { type: 'array' } } } })
  await pipeline(failures.items, f => agent(
    `runId=${setup.runId}. Triage this item: ${JSON.stringify(f)}. If plausibly flaky, re-run the exported replay once before deciding. Create a finding.`,
    { agentType: A('triage'), label: `triage ${f.id ?? ''}`, phase: 'Triage' }))
} finally {
  // 7) REPORT + device return: runs even if there is an error
  phase('Report')
  const rep = await agent(
    `runId=${setup.runId}. Export replays for every completed target, render report (md, html, junit), release leases ${JSON.stringify(setup.leases.map(l => l.leaseId))}. Return report paths and a 5-line summary.`,
    { agentType: A('coordinator') })
  log(rep)
}
```

### Other workflows

- **`explore.js` (exploratory bug hunt, M6):** Setup → Explore → Reproduce → Spec → Report. Each persona (default: new user, edge input, accessibility, impatient) gets a generated exploration spec and its own isolated browser; an `explorer` agent explores within an action budget and returns candidates with the shortest steps, expected and observed. Per candidate, a **separate** explorer agent in *reproduce* mode gets only the title, steps and expected (never the observed result) and starts with `browser_close`, which gives the next navigation a fresh, empty isolated browser (verified: no cookies or storage survive). Only reproduced candidates become findings, and the planner drafts a regression spec for each. Pipelined per persona, so reproduction starts as soon as that persona finishes.
- **Plan phase in `run.js` (M6):** with `feature` and no `specs`, the `planner` writes specs from the description and the project's testIDs (Grep/Glob), validates them and saves them; `spec_save` writes specs given as YAML text to `.paritest/specs/<id>.yaml` so people can read and edit them.
- **`healer` (M6):** proposes a unified diff for a stale spec (renamed target, changed flow, slower UI) with evidence ids, never applies it, and refuses to "fix" what is a product bug.
- **`regress.js` (cheap, LLM-free regression, M4):** Setup → Replay → Triage → Report. The coordinator (haiku) only creates the run and calls `replay_run` once per platform; qa-core runs Playwright / Maestro and imports the results. The only LLM work is triage, and only for targets that failed or are flaky (one triage agent per spec). When everything passes, no agent other than the coordinator runs. This should be the default mode in CI.

### Fallback path without workflows

For users who do not have dynamic workflows enabled (e.g. on plans where they are off by default), `/paritest:qa` first tries the `Workflow` tool with `name: "paritest:run"`; if the tool is not available or the call is rejected, it runs the same phases itself: it takes the leases, starts the runner subagents in parallel in a single message (at most 4), starts an oracle for each target as its runner finishes, runs the parity analyst for multi-platform specs, and at the end, in every case, calls release, `run_finish` and `report_render` (md and html). The skill itself orchestrates step by step, so it is slower than the workflow, but it works everywhere.

### Demo (`/paritest:demo`)

Because a marketplace install copies only `plugins/paritest`, the demo app ships inside the plugin: `demo/web` (an Expo static web export, ~420 KB) and `demo/specs` (a copy of `examples/specs`; a test verifies that they are identical). `tools/build-demo.mjs` (at the repo root, not included in the plugin) regenerates both. `scripts/serve-demo.mjs` is a dependency-free SPA server that binds only to `127.0.0.1`, does not go outside its folder and shuts itself down after 30 minutes. When reading a spec file, qa-core accepts, besides the project folder, only the `<plugin>/demo/specs` folder (`PARITEST_PLUGIN_ROOT`).

The demo app has three deliberate bugs (a date in the `"2026-12-06 09:00:00 UTC"` format becoming "Invalid Date" in WebKit, the yearly price disappearing on iPhone because of a 400 px breakpoint, and the Restore button overflowing the screen on phones) and two differences declared as expected in the spec (a desktop-only banner, the "Click/Tap" hint).

### Skills (entry points)

- `/paritest:qa`: The entry point that talks to the user. Depending on what is asked (`run`, `explore`, `regress`), it starts the corresponding workflow.
- `/paritest:doctor`: Checks the environment: node, adb, emulator, Playwright browsers, Maestro, Expo; on macOS, also Xcode and simctl. Lists what is missing, together with install commands. With `--tools` it starts each pinned driver MCP, lists its tools and fails if a tool the runners use is missing (the `tools` lists in `drivers.json`; a test keeps them in step with the tool names in agents, skills and workflows).
- `spec-authoring`, `platform-quirks`, `subscription-testing`: Reference skills that agents load through their `skills:` field.

---

## 9. Hooks

`hooks/hooks.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs", "--quiet"] } ] }
    ],
    "PostToolUse": [
      { "matcher": "mcp__plugin_paritest_qa-core__verdict_set",
        "hooks": [ { "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/scripts/notify-fail.mjs"] } ] }
    ]
  }
}
```

- **`doctor.mjs --quiet`:** Prints a one-line warning only if something is missing.
- **`notify-fail.mjs`** (optional): On `fail` verdicts, a short notification appears in the terminal.
- **Tracing and the host guard are not written as hooks; they are done inside the driver gateway (§5.0).** If they were done with hooks, mapping the calls of runners running in parallel to the right run would require relying on a single `active-run` file, and the records would get mixed up when two runs ran at the same time.
- In hook commands and arguments, `${user_config.*}` can be used only in exec form (`args`). It cannot be used in shell form; if it is, the hook fails with an error and does not run. Hook processes can also read the values from the `CLAUDE_PLUGIN_OPTION_<KEY>` env variable.
- **Windows:** In exec form, `command` must resolve to a real executable file (`.exe`); `npx`/`.cmd` shims cannot be started without a shell. That is why hooks always use `"command": "node"` and a direct script path.

---

## 10. Platform strategy

| Platform | Locally (no macOS required) | CI | Note |
|---|---|---|---|
| Web | Playwright, profiles: `web:desktop-chrome`, `web:iphone-webkit`, `web:pixel-chrome` | ubuntu runner, `npx playwright test` | Zero setup. iPhone emulation with WebKit is not real iOS Safari; it is a close approximation of it |
| Android | mobile-mcp + emulator or USB device (adb) | ubuntu runner + `reactivecircus/android-emulator-runner` + Maestro | A development build or an APK for Expo |
| iOS | **None** (Xcode runs only on macOS) | **macOS runner + simulator + Maestro**. Results are added to the run with `run_import` | A cloud real-device (BrowserStack/LambdaTest, Appium) adapter can be added later |

### CLI and the iOS CI workflow (M5)

`servers/qa-core/dist/cli.js` is a second bundle for CI that needs neither the MCP server nor a database: `validate <spec.yaml>...`, `export-maestro --platform ios|android --app-id <id> --out <dir> <spec.yaml>...`, `export-playwright --base-url <url> --out <dir> <spec.yaml>...`. Maestro flows compile with the overrides of the target platform (`platform_overrides.ios` on iOS).

`.github/workflows/paritest-ios.yml` runs on a macOS runner: exports the iOS flows with the CLI, builds the demo app for the simulator (Expo prebuild, Release, JS bundled, no signing), boots an iPhone simulator, installs the app, replays every flow with the pinned Maestro (`MAESTRO_VERSION`), and uploads `results/<specId>/` (screenshots `paritest-after-<step>.png`, `junit.xml`) as an artifact. Locally, `run_import` with `format: "maestro"` and `platform: "ios"` brings each spec's folder into a run that has iOS targets, so iOS enters the same parity report. It runs on master when the demo, the specs or the replay compiler change, on demand, and on PRs labelled `ios`.

Learned on the first runs (Xcode 26, iOS 26.2 simulator, Maestro 2.10.0): the app scheme is named after the workspace (other schemes belong to pods); Maestro names its output folders after the flow, so flows are named by spec id (a `:` breaks artifact uploads); `hideKeyboard` fails on React Native screens on iOS, so iOS flows do not emit it; the first flow on a cold simulator can lose the XCTest driver (`DeviceUnreachableException`), so a failed flow is retried once, as `replay_run` does. Maestro reports step progress (screenshots) but no observed values, so iOS takes part in step-outcome parity and its screenshots appear in the report, while value parity needs the web or Android columns. A future improvement is capturing values with Maestro's `copyTextFrom`.

### iOS flow, in two stages

1. **Replay mode (MVP):** Maestro YAML is generated with `replay_export` from the spec and trace verified on web and Android. The `paritest-ios.yml` workflow boots the simulator on a macOS runner, installs the app's simulator build, runs `maestro test`, and uploads the report and screenshots as artifacts. Locally, the `/paritest:regress --import-ci <artifact>` command adds the results to the same run, and iOS enters the parity diff too.
2. **Agent mode (later):** Claude Code is run headless (`claude -p`) on a macOS runner, the plugin is installed, and the `runners:ios` agent runs on the simulator with mobile-mcp. Requirements: the `ANTHROPIC_API_KEY` secret, and `Workflow` and the plugin MCP tools being allowed in the permission rules (no approval prompt appears in `-p` mode). Cost and time limits should be set.

macOS runner minutes are free in public repos and expensive in private repos. So the iOS job should run only on the `main` branch and on labeled PRs.

---

## 11. Reliability (flakiness) architecture

- **Wait conditions are written explicitly.** `expect.visible` and `timeout_ms` are used; `sleep` is forbidden.
- **Selector priority:** testId > accessibilityLabel > role+name > text. For an app to count as testable, a `testID` convention is required; the example app demonstrates it.
- **Retry policy:** When a failure occurs, it is run once more with deterministic replay. If it passes this time, it is marked `flaky` and written to `flake_history`. If it fails twice, it goes to triage.
- **Isolation:** Each run works with its own test user (`qa+{{run_id}}@…`), and the state is reset with `setup_api`. Each runner has its own device lease.
- **Mandatory evidence:** `verdict_set` cannot be called without evidence. Every `fail` row in the report links to a screenshot.
- **Sensitive data masking:** In network and console evidence, tokens, cookies and `Authorization` headers are masked by qa-core.

---

## 12. Subscription testing pack (`subscription-testing` skill)

- **Ready-made spec templates:** paywall display, monthly and yearly purchase, starting a trial, restore, access after cancellation, entitlement after reinstall.
- **Platform sandbox guide:** Google Play license test users and test cards, iOS StoreKit sandbox together with a StoreKit configuration file, the payment provider's test mode on web, and the distinction between test store and sandbox if RevenueCat is used.
- **Ready-made parity checks:** price and currency, trial text, presence of the restore button, plan order, legal links (privacy and terms of use).
- **Prohibitions:** The agent does not touch real payment methods; it works only in sandbox and test mode.

---

## 13. Cost control

- **The oracle reads evidence selectively.** It looks at the a11y tree and the observation texts first. It opens a screenshot only for the steps in the assertion's `evidence_from` field, and only when the text is not enough. This rule matters because visual reading is the most expensive item.
- Runners run with `sonnet` and a `maxTurns` limit. The deciding agents (oracle, parity, triage) use `opus`, and the coordinator uses `haiku`.
- In CI, the default is `regress` mode. Agentic mode steps in only when a new spec runs for the first time or when a replay breaks.
- A `medium` workflow size guideline is recommended. The number of agents per run is limited by `budgets.maxAgentsPerRun`; the coordinator enforces it.
- To avoid permission prompts during long runs, the README gives recommended allow rules: the plugin's MCP tools (`mcp__plugin_paritest_qa-core__*`) and the workflow permission `Workflow(paritest:run)` (verified, see §8).

---
