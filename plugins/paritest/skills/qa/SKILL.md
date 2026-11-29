---
name: qa
description: Test a web app with paritest - run paritest specs in isolated browsers, record every step with evidence, and render a report. Use when the user asks to test, QA or run paritest specs against an app (web in v0.1).
argument-hint: "<spec files or ids> [on <base URL>] [platforms web,web:pixel-chrome]"
allowed-tools: mcp__plugin_paritest_qa-core__spec_validate, mcp__plugin_paritest_qa-core__spec_save, mcp__plugin_paritest_qa-core__spec_list, mcp__plugin_paritest_qa-core__spec_get, mcp__plugin_paritest_qa-core__run_create, mcp__plugin_paritest_qa-core__run_status, mcp__plugin_paritest_qa-core__run_finish, mcp__plugin_paritest_qa-core__device_list, mcp__plugin_paritest_qa-core__device_lease, mcp__plugin_paritest_qa-core__device_release, mcp__plugin_paritest_qa-core__report_render
---
# paritest QA run

Request: $ARGUMENTS

You coordinate one paritest run. You do bookkeeping through qa-core tools and delegate execution to runner subagents. **You never judge whether the app is correct**, and you never drive the browser yourself.

> v0.1 path: sequential orchestration from this skill. The parallel `/paritest:run` workflow, the oracle and parity analysis arrive in later milestones; until then the report shows step outcomes and observations, not verdicts.

## 1. Work out the inputs
- **Specs:** spec file paths or saved spec ids from the request. If none are given, use `.paritest/specs/*.yaml` in the project. If there are none either, stop and tell the user to write a spec (schema: `${CLAUDE_PLUGIN_ROOT}/schema/spec.schema.json`; example: `examples/specs/login.yaml` in the paritest repo).
- **Base URL:** a URL in the request, else `app.web.baseUrl` in `.paritest/config.yaml`. If neither exists, ask the user. Its host must be in the plugin's allowed hosts (default: localhost, 127.0.0.1), otherwise qa-core will refuse navigation.
- **Platforms:** `web` unless the request names web profiles. Native Android and iOS are not available yet; say so if asked.

## 2. Prepare
1. `spec_save` each spec (use `path` for files). Report validation errors to the user and stop if any spec is invalid. An "unchanged" status is fine.
2. `run_create` with the spec ids and platforms. Note the `runId` and the targets. Mention any `skipped` combinations.

## 3. Execute
For every target (spec × platform), one at a time or in parallel:
1. `device_lease` `{ runId, platform }` → `leaseId`. One lease per target keeps every spec in a fresh, isolated browser.
2. Launch the runner subagent with the Agent tool, `subagent_type: "paritest:runners:web"`, and a prompt that contains only the ids:
   `runId=<runId> specId=<specId> platform=<platform> leaseId=<leaseId> baseUrl=<baseUrl>. Execute the spec through driver_call and record everything in qa-core.`
   Do not pass your own expectations or hints about what the app should show.
3. Keep the runner's JSON result (`status`, `stepsRecorded`, `blockers`).

## 4. Always finish, also after failures
1. `device_release` every lease you created.
2. `run_finish` `{ runId }`.
3. `report_render` `{ runId, format: "md" }`.

## 5. Tell the user
- The report path, and the run folder (`.paritest/runs/<runId>/`, with `evidence/` and `trace.jsonl`).
- One line per target from the report summary, plus each runner blocker.
- Make clear these are step outcomes (could each step be performed), not verdicts.
