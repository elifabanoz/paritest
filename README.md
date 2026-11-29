# paritest

Multi-agent QA plugin for Claude Code. One platform-agnostic test spec runs on **web, Android and iOS** in parallel, an **independent oracle agent** judges every assertion strictly from evidence, and a single report shows **exactly where your platforms disagree**.

> Status: design phase. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Requirements

- Claude Code and Node.js >= 22.13
- Google Chrome for the default web profile

On the first run paritest installs its pinned browser driver (`@playwright/mcp`) into the plugin's data folder, and **downloads the browsers a profile needs** (Playwright Chromium for `web:pixel-chrome`, WebKit for `web:iphone-webkit`, ~60-150 MB each) into the shared Playwright cache. Later runs reuse them. Run `/paritest:doctor` to see what is installed.

## Roadmap

- **v0.1** — zero-setup web parity (desktop Chrome, iPhone-sized WebKit, Pixel-sized Chrome), evidence-based oracle, HTML parity report, demo app
- **v0.2** — native Android (emulator / USB device)
- **v0.3** — iOS simulator on CI (macOS runner), replay export to Playwright / Maestro

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md) — free for personal, research, educational and other noncommercial use.
For commercial use, please get in touch: https://elifabanoz.com
