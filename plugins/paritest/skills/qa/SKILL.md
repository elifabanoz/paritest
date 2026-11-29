---
name: qa
description: Test a web app with paritest - run paritest specs in isolated browsers across web profiles (desktop Chrome, iPhone WebKit, Pixel Chromium), record every step with evidence, and render a report. Use when the user asks to test, QA or run paritest specs against an app (web in v0.1).
argument-hint: "<spec files or ids> [on <base URL>] [on web, web:iphone-webkit, web:pixel-chrome]"
allowed-tools: Workflow(paritest:run), mcp__plugin_paritest_qa-core__spec_validate, mcp__plugin_paritest_qa-core__spec_save, mcp__plugin_paritest_qa-core__spec_list, mcp__plugin_paritest_qa-core__spec_get, mcp__plugin_paritest_qa-core__run_create, mcp__plugin_paritest_qa-core__run_status, mcp__plugin_paritest_qa-core__run_finish, mcp__plugin_paritest_qa-core__device_list, mcp__plugin_paritest_qa-core__device_lease, mcp__plugin_paritest_qa-core__device_release, mcp__plugin_paritest_qa-core__report_render
---
# paritest QA run

Request: $ARGUMENTS

You start one paritest run and report back. **You never judge whether the app is correct**, and you never drive a browser yourself.

## 1. Work out the inputs
- **Specs:** spec file paths or saved spec ids from the request. If none are given, use `.paritest/specs/*.yaml` in the project. If there are none either, stop and tell the user to write a spec (schema: `${CLAUDE_PLUGIN_ROOT}/schema/spec.schema.json`; example: `examples/specs/login.yaml` in the paritest repo).
- **Base URL:** a URL in the request, else `app.web.baseUrl` in `.paritest/config.yaml`. If neither exists, ask the user. Its host must be in the plugin's allowed hosts (default: localhost, 127.0.0.1), otherwise qa-core refuses navigation.
- **Platforms:** web profiles named in the request. "all web profiles" / "parity" means `web:desktop-chrome`, `web:iphone-webkit`, `web:pixel-chrome`. Default: `web`. Native Android and iOS are not available yet; say so if asked.

## 2a. Preferred: the parallel workflow
If the **Workflow** tool is available, call it with `name: "paritest:run"` and
`args: { "specs": [...], "platforms": [...], "baseUrl": "..." }` (pass arrays as JSON values, not strings).
It saves the specs, leases one isolated browser per target, runs the targets in parallel and always releases the browsers and renders the report. When it finishes, go to step 3 with its result `{ runId, reportPath, summary, runners, error }`.
If the Workflow tool is not available, or the call is refused, use 2b.

## 2b. Fallback: the same phases without workflows
1. `spec_save` each spec (use `path` for files). Report validation errors and stop if any spec is invalid.
2. `run_create` with the spec ids and platforms. Note the `runId`, the targets and any `skipped` combinations.
3. `device_lease` `{ runId, platform }` once **per target** (one isolated browser each).
4. Launch one runner subagent per target with the Agent tool, `subagent_type: "paritest:runners:web"`, **all in the same message** so they run in parallel (at most 4 at a time; start the next batch when one finishes). Prompt with ids only:
   `runId=<runId> specId=<specId> platform=<platform> leaseId=<leaseId> baseUrl=<baseUrl>. Execute the spec through driver_call and record everything in qa-core.`
   Do not add your own expectations or hints about what the app should show.
5. Always, also after failures: `device_release` each lease, `run_finish` (releases anything still active), `report_render` `{ runId, format: "md" }`.

## 3. Tell the user
- The report path and the run folder (`.paritest/runs/<runId>/`, with `evidence/` and `trace.jsonl`).
- One line per target from the summary, plus each runner blocker.
- Observations that differ between profiles (the report's "Same?" column) are worth pointing out, as facts, without calling them bugs yet.
- Make clear these are step outcomes (could each step be performed), not verdicts. Verdicts and parity analysis come from the oracle and parity analyst in a later version.
