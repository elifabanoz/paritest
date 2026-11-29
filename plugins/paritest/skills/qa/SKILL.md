---
name: qa
description: Test an app with paritest - run paritest specs in isolated browsers across web profiles (desktop Chrome, iPhone WebKit, Pixel Chromium) and on Android devices or emulators, judge assertions with an independent oracle, diff the platforms and render an HTML parity report. Use when the user asks to test, QA or run paritest specs against an app (web and Android).
argument-hint: "[regress] <spec files or ids> [on <base URL>] [on web, web:iphone-webkit, web:pixel-chrome, android]"
allowed-tools: Workflow(paritest:run), Workflow(paritest:regress), Workflow(paritest:explore), mcp__plugin_paritest_qa-core__replay_run, mcp__plugin_paritest_qa-core__replay_export, mcp__plugin_paritest_qa-core__flake_score, mcp__plugin_paritest_qa-core__spec_validate, mcp__plugin_paritest_qa-core__spec_save, mcp__plugin_paritest_qa-core__spec_list, mcp__plugin_paritest_qa-core__spec_get, mcp__plugin_paritest_qa-core__run_create, mcp__plugin_paritest_qa-core__run_status, mcp__plugin_paritest_qa-core__run_finish, mcp__plugin_paritest_qa-core__device_list, mcp__plugin_paritest_qa-core__device_lease, mcp__plugin_paritest_qa-core__device_release, mcp__plugin_paritest_qa-core__report_render
---
# paritest QA run

Request: $ARGUMENTS

You start one paritest run and report back. **You never judge whether the app is correct**, and you never drive a browser yourself.

## 1. Work out the inputs
- **Specs:** spec file paths or saved spec ids from the request. If none are given, use `.paritest/specs/*.yaml` in the project. If there are none either but the request describes what to test ("the signup flow"), pass that description as `feature`: the planner writes the specs from it and the project source, and saves them to `.paritest/specs/`. Without specs and without a description, ask what to test.
- **Base URL:** a URL in the request, else `app.web.baseUrl` in `.paritest/config.yaml`. If neither exists, ask the user. Its host must be in the plugin's allowed hosts (default: localhost, 127.0.0.1), otherwise qa-core refuses navigation.
- **Platforms:** web profiles and `android` named in the request. "all web profiles" / "parity" means `web:desktop-chrome`, `web:iphone-webkit`, `web:pixel-chrome`. Default: `web`. iOS runs on CI and is imported later; say so if asked.
- **Android app id** (only with `android`): the package name from the request, else `app.android.package` in `.paritest/config.yaml`; if neither exists, ask. The app must already be installed on an attached device or running emulator (`device_list` shows them).

## Mode
- **run** (default): agents execute the specs, an oracle judges, the platforms are diffed. At the end, replays are exported to `.paritest/replay/` for every target that completed.
- **regress** (the request says regress, replay or re-run cheaply, or CI): no runner or oracle agents. qa-core replays the exported Playwright tests and Maestro flows, retries failures once (fail-then-pass is flaky), and a triage agent looks only at what broke. Needs saved spec ids that have been run once in run mode on the same platforms. Go to section 2c.
- **explore** (the request says explore, hunt for bugs, or has no flow in mind): personas explore the app in isolated browsers; a separate agent reproduces every candidate from its steps alone in a fresh browser; only reproduced defects become findings, and the planner drafts specs for them. Workflow tool with `name: "paritest:explore"` and `args: { "baseUrl": "...", "platform": "web" (or a web profile), "personas": [optional], "budget": 40 }`. It needs workflows; without them, say that explore mode is not available and offer run mode.

## 2a. Preferred: the parallel workflow
If the **Workflow** tool is available, call it with `name: "paritest:run"` and
`args: { "specs": [...] or "feature": "...", "platforms": [...], "baseUrl": "...", "appIds": { "android": "..." } }` (pass arrays and objects as JSON values, not strings; `appIds` only with android).
It saves the specs, leases one isolated browser per target, runs the targets in parallel, has an independent oracle judge each target, diffs the platforms, and always releases the browsers and renders the reports. When it finishes, go to step 3 with its result `{ runId, reportPath, summary, runners, parity, error }`.
If the Workflow tool is not available, or the call is refused, use 2b.

## 2b. Fallback: the same phases without workflows
1. Without specs: launch `subagent_type: "paritest:planner"` with the feature description, platforms and base URL; use the spec ids it returns. Then `spec_save` each spec file (use `path`). Report validation errors and stop if any spec is invalid.
2. `run_create` with the spec ids and platforms. Note the `runId`, the targets and any `skipped` combinations.
3. `device_lease` `{ runId, platform }` once **per web target** (one isolated browser each), and **once for android** (one device; its targets run one after another on that lease).
4. Launch one runner subagent per target with the Agent tool: `subagent_type: "paritest:runners:web"` for web targets, `"paritest:runners:android"` for android targets. Start web targets and the first android target in the same message so they run in parallel (at most 4 at a time); start the next android target only after the previous one on that device finished. Prompt with ids only:
   web: `runId=<runId> specId=<specId> platform=<platform> leaseId=<leaseId> baseUrl=<baseUrl>. Execute the spec through driver_call and record everything in qa-core.`
   android: `runId=<runId> specId=<specId> platform=android leaseId=<leaseId> appId=<package>. Execute the spec through driver_call and record everything in qa-core.`
   Do not add your own expectations or hints about what the app should show.
5. As each runner finishes, launch an oracle subagent for that target: `subagent_type: "paritest:oracle"`, prompt `runId=<runId> specId=<specId> platform=<platform>. Judge every assertion of the spec on this platform strictly from the recorded evidence and record each verdict with verdict_set.` Pass ids only, never the runner's result.
6. For every spec that ran on two or more platforms, once all its targets are done: `subagent_type: "paritest:parity-analyst"`, prompt `runId=<runId> specId=<specId>. Compute the parity diff, separate real defects from expected platform differences using the evidence, and annotate each real diff.`
7. Always, also after failures: `device_release` each lease, `run_finish` (releases anything still active), `report_render` `{ runId, format: "md" }` and `{ runId, format: "html" }`.

## 2c. Regress mode
Preferred: the Workflow tool with `name: "paritest:regress"` and `args: { "specs": [saved spec ids], "platforms": [...], "baseUrl": "..." (web, optional), "deviceIds": { "android": "..." } (optional) }`. Its result is `{ runId, reportPath, replays, triage, error }`.
Without workflows: `run_create` (mode `replay`); `replay_run` once per platform (web profiles can run at the same time); for every target that failed or is flaky, one `paritest:triage` subagent per spec with the replay outcomes; then `run_finish` and `report_render` md and html.
Tell the user how many targets passed, which are flaky (with `flake_score` if useful) and which failed, and the findings.

## 3. Tell the user
- The HTML report path first (it is the shareable artifact), then the run folder (`.paritest/runs/<runId>/`, with `report.md`, `evidence/` and `trace.jsonl`).
- The real cross-platform differences, one line each, as the parity analyst noted them; then how many expected differences were filtered and why.
- Failed and inconclusive assertions per platform, with the oracle's reasoning.
- Runner blockers, if any.
- Report facts from qa-core only. Do not add your own judgement of the app.
