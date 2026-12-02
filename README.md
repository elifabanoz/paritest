<p align="center">
  <img src="assets/paritest-icon-128.png" width="128" height="128" alt="paritest: a grid of green cells with one amber cell shifted out of line">
</p>

# paritest

[![ci](https://github.com/elifabanoz/paritest/actions/workflows/ci.yml/badge.svg)](https://github.com/elifabanoz/paritest/actions/workflows/ci.yml)

**One test spec. Web, Android, iOS. An independent judge that can't pass a step without evidence — and a report that shows you exactly where your platforms disagree.**

paritest is a multi-agent QA plugin for [Claude Code](https://claude.com/claude-code). You describe a flow once, at the level of intent ("tap *Go Premium*, read the plan prices"). Runner agents execute it on every platform in parallel and record every step with screenshots and accessibility trees. A separate oracle agent, which never sees the runners' narrative, judges your assertions from that evidence alone. A parity analyst compares the platforms and separates real defects from differences you declared as expected.

> **Web profiles work with zero setup:** desktop Chrome, iPhone (WebKit engine + iPhone viewport) and Pixel (Chrome + Pixel viewport). Native Android runs on an emulator or USB device, and iOS replays run on a macOS CI runner (see [Platforms](#platforms)).

![A paritest parity report: three real differences on the phone profiles, two expected differences filtered, and the iPhone screenshot with a missing price, an Invalid Date and a clipped button](docs/report.gif)

<sub>A real run of the bundled demo. **[Open the sample report →](https://elifabanoz.github.io/paritest/sample-report.html)**</sub>

## Quick start

```
/plugin marketplace add elifabanoz/paritest
/plugin install paritest@paritest
/paritest:demo
```

`/paritest:demo` serves a small bundled app with three deliberate cross-platform bugs, runs it on all three web profiles and opens the HTML parity report. No app of your own needed. From a clean install to the report it takes **under 5 minutes**: the slowest of three fresh-machine runs (empty npm cache, no browsers downloaded yet, ~85 Mbit/s link, Google Chrome installed) took 4 min 3 s.

Then point it at yours:

```
/paritest:qa .paritest/specs/signup.yaml on http://localhost:3000 on all web profiles
```

## What you get

A single HTML file per run: rows are the steps of your spec, columns are the platforms, every cell is the screenshot of that step on that platform. Cells where a platform disagrees are framed in amber with a one-sentence explanation; failed assertions stay red. Differences you declared as expected (a desktop-only banner, "Click" vs "Tap") are listed separately with your reason, so they never drown out the real ones.

![Findings: three real differences, two expected differences filtered with the spec's reasons](docs/report-findings.png)

![The same step on desktop Chrome, iPhone (WebKit) and Pixel (Chrome); the two phone cells are framed in amber with the reason underneath](docs/report-grid.png)

From the bundled demo:

| Found | Desktop Chrome | iPhone (WebKit) | Pixel (Chrome) |
|---|---|---|---|
| Yearly price | `$39.99 / year` | **missing** | `$39.99 / year` |
| Trial end | `Trial ends Dec 6, 2026` | **`Trial ends Invalid Date`** | `Trial ends Dec 6, 2026` |
| Restore purchases button | visible | **cut off** | **cut off** |
| App banner | shown | absent — *expected, desktop only* | absent — *expected* |

## Three ways to run

| | What happens | LLM cost |
|---|---|---|
| `/paritest:qa <specs or a description>` | **run**: runner agents execute the specs on every platform in parallel, an independent oracle judges each assertion from evidence, a parity analyst separates real defects from expected differences, triage files findings. No spec yet? Describe the flow and the planner writes one from your code's testIDs. Replays are exported at the end. | the full run (the demo: about $2) |
| `/paritest:qa regress <spec ids>` | **regress**: no runner or oracle agents. qa-core replays the exported Playwright tests (web) and Maestro flows (Android), retries failures once and classifies fail-then-pass as **flaky**; parity is computed deterministically; a triage agent looks only at what broke. | only when something breaks (the demo: $0.13) |
| `/paritest:qa explore <url>` | **explore**: personas (new user, odd inputs, accessibility, impatient) hunt for defects in isolated browsers; a separate agent reproduces each candidate from its steps alone in a fresh browser; only reproduced defects become findings, with draft specs. | per persona |

Replays also run in CI without Claude: see [`ci/github/`](ci/github) for a copy-paste regression workflow, and this repo's own [`paritest-web`](.github/workflows/paritest-web.yml) workflow, which replays the demo on all three web profiles on every change.

## Platforms

| Platform | Agent runs | LLM-free replays | Setup |
|---|---|---|---|
| Web: `web:desktop-chrome`, `web:iphone-webkit`, `web:pixel-chrome` | ✅ | ✅ Playwright | none; browsers download on first use |
| Android: emulator or USB device | ✅ through mobile-mcp | ✅ Maestro | Android SDK, a running emulator or device, your app installed |
| iOS | — | ✅ Maestro on a macOS CI runner, imported with `run_import` | [`paritest-ios.yml`](.github/workflows/paritest-ios.yml) (runs on this repo's demo) |

## How it is different

| | Driver MCPs (Playwright, mobile-mcp, Appium) | paritest |
|---|---|---|
| Test definition | Imperative tool calls per platform | One intent-level spec, same step ids on every platform |
| Who decides pass/fail | The agent that ran the test | An independent oracle that only sees evidence; no verdict without evidence |
| Cross-platform comparison | — | Parity diff by step and observed value, with declared expected differences |
| Isolation | One shared browser / device per session | One isolated browser (or device lease) per spec × platform |
| Audit trail | Chat transcript | Every driver call traced, every screenshot and tree stored and hashed |

paritest does not reimplement drivers: it runs pinned versions of existing driver MCPs behind its own gateway.

## A spec

```yaml
id: paywall-parity
title: Paywall looks the same everywhere
version: 1
platforms: [web]            # bare web = every web profile
steps:
  - id: open-paywall
    intent: "Tap the 'Go Premium' button"
    target: { testId: upgrade-button }
    expect:
      - visible: { testId: paywall }
  - id: read-paywall
    intent: "Read what a buyer sees"
    observe:
      yearly_price:   { testId: plan-yearly-price, type: price }
      restore_button: { testId: restore-purchases, type: visibility }
      app_banner:     { testId: app-banner, type: presence }
assertions:
  - id: paywall-complete
    check: "Both plan prices and a fully visible Restore purchases button are shown"
    evidence_from: [read-paywall]
parity:
  compare: [yearly_price, restore_button, app_banner, status]
  expected_differences:
    - key: app_banner
      platforms: [web:iphone-webkit, web:pixel-chrome]
      rule: may_be_absent
      reason: "Desktop-only banner"
```

Full schema: [`plugins/paritest/schema/spec.schema.json`](plugins/paritest/schema/spec.schema.json). Examples: [`examples/specs`](examples/specs).

## How it works

```
/paritest:qa  ──►  workflow  run.js
                   Setup ─► Execute (runners, parallel) ─► Verify (oracle) ─► Parity (analyst) ─► Report
                                │                              │                    │
                                ▼                              ▼                    ▼
                   qa-core MCP: specs · runs · leases · driver gateway · evidence · verdicts · diffs · reports (SQLite)
                                │
                                ▼
                   pinned driver MCPs, one process per lease (Playwright MCP today; mobile-mcp next)
```

- **Runners never judge.** They record whether each step could be performed, plus evidence.
- **The oracle sees evidence, not stories.** Runner notes are withheld from it; `verdict_set` refuses verdicts without evidence from the assertion's steps.
- **Every lease is isolated.** Each spec × platform gets its own browser process; no cookies, storage or pages are shared (tested).
- **Everything is traceable.** Driver calls go through qa-core's gateway: traced per step, URL-guarded against an allowlist, passwords masked in traces.

Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Requirements

- Claude Code and Node.js >= 22.13
- Google Chrome for the default web profile

On the first run paritest installs its pinned browser driver (`@playwright/mcp`) into the plugin's data folder, and **downloads the browsers a profile needs** into the shared Playwright cache: WebKit for `web:iphone-webkit` (~60 MB). `web:desktop-chrome` and `web:pixel-chrome` run on your installed Google Chrome; without Chrome, the Pixel profile falls back to Playwright Chromium (~170 MB download, no headless shell) and the desktop profile cannot run. Later runs reuse the downloads. Run `/paritest:doctor` to see what is installed and which tools the pinned drivers offer.

**Permissions:** `/paritest:qa` and `/paritest:demo` allow the plugin's own tools for the agents they start, so a run does not stop at a prompt for every step. If you start paritest's workflows another way, for example headless with `claude -p` in CI, allow them in `.claude/settings.json`:

```json
{ "permissions": { "allow": ["mcp__plugin_paritest_qa-core__*", "Workflow(paritest:run)", "Workflow(paritest:regress)"] } }
```

**Honest note on the iPhone profile:** it is WebKit with an iPhone viewport, user agent and touch input. That catches most Safari engine bugs and small-screen layout bugs, but it is not iOS. The demo shows both sides: on the real iOS simulator in CI, the trial date reads "Invalid Date" too (React Native's Hermes engine rejects the same timestamp) and the Restore button is cut off too, but the yearly price is shown, because that simulator (iPhone Air) is wider than the 400 pt breakpoint while the emulated iPhone 15 is not. Run both when it matters.

**Native Android** gives the same picture as real iOS: on a Pixel 7 emulator (412 dp wide) the demo shows "Trial ends Invalid Date" and a Restore button that runs off the right edge, while the yearly price stays visible. Android reports element bounds already cut to the screen, so the Android runner reads "ends exactly at the edge while its siblings keep a margin" as clipped.

Navigation is limited to the plugin's allowed hosts (default `localhost`, `127.0.0.1`; set `allowed_hosts` in the plugin options). paritest never uses real payment methods.

## Roadmap

- **v0.1** ✅ web profiles in parallel, evidence-based oracle, parity diff, HTML parity report, demo app
- **v0.2** ✅ Android through mobile-mcp: the same spec on web profiles and an Android emulator in one parity report
- **v0.3** ✅ LLM-free replays (Playwright, Maestro), regress mode, flake classification, triage findings, CI templates
- **v0.4** ✅ iOS replays on a macOS CI runner (demo built for the simulator, Maestro), imported into the same parity report
- **Next**: Appium / cloud device adapters, iOS agent runs on CI, more report formats (JUnit)

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Issues labelled [good first issue](https://github.com/elifabanoz/paritest/labels/good%20first%20issue) are a good place to start.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md) — free for personal, research, educational and other noncommercial use.
For commercial use, please get in touch: https://elifabanoz.com
