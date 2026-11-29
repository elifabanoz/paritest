---
name: demo
description: See paritest catch real cross-platform bugs in two minutes, without your own app - serves the bundled demo app and runs its specs on desktop Chrome, iPhone WebKit and Pixel Chromium, then shows the HTML parity report.
allowed-tools: Bash(node *), Workflow(paritest:run), mcp__plugin_paritest_qa-core__spec_save, mcp__plugin_paritest_qa-core__run_create, mcp__plugin_paritest_qa-core__run_status, mcp__plugin_paritest_qa-core__run_finish, mcp__plugin_paritest_qa-core__device_lease, mcp__plugin_paritest_qa-core__device_release, mcp__plugin_paritest_qa-core__report_render
---
# paritest demo

The plugin ships a small demo app (login, home, paywall) with three deliberate cross-platform bugs and two legitimate platform differences. This demo runs it on three web profiles and shows how paritest separates the two. Do not tell the user what the bugs are before the run: the report should show them.

1. **Start the demo app.** Run this with the Bash tool **in the background** (`run_in_background: true`):
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/serve-demo.mjs" --port 8099
   ```
   Wait until its output has the line `paritest demo ready: http://localhost:8099`. If the port is in use, retry with `--port 8098`, and use that port below. It stops by itself after 30 minutes.
2. **Run the specs** exactly as `/paritest:qa` does (preferred: the Workflow tool with `name: "paritest:run"`), with:
   - specs: `["${CLAUDE_PLUGIN_ROOT}/demo/specs/login.yaml", "${CLAUDE_PLUGIN_ROOT}/demo/specs/paywall.yaml"]`
   - platforms: `["web:desktop-chrome", "web:iphone-webkit", "web:pixel-chrome"]`
   - baseUrl: `http://localhost:<port>`

   If the Workflow tool is not available, follow the fallback in the `qa` skill (`${CLAUDE_PLUGIN_ROOT}/skills/qa/SKILL.md`, section 2b) with the same inputs.
   On the very first run paritest installs its browser driver and downloads WebKit and Chromium; mention that this one-time step can take a minute or two.
3. **Stop the demo app** (stop the background Bash task).
4. **Show the result:** the HTML report path first (suggest opening it in a browser), then the real differences the parity analyst found, how many expected differences were filtered and why, and the failed assertions per profile. Report what the run found; do not add differences it did not find.
