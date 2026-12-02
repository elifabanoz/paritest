---
name: doctor
description: Check that this machine can run paritest - Node.js version, Playwright browsers, adb and emulators, Maestro, Xcode on macOS - list the tools of the pinned driver MCPs, and print install commands for anything missing.
allowed-tools: Bash(node *)
---
# paritest doctor

Run the environment check with the driver tool listing and show its output to the user:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs" --tools
```

It checks Node.js, the pinned web driver, Google Chrome (where Playwright looks for it, and which profiles use it), the Playwright browsers at the revisions the pinned driver needs (WebKit; Chromium only when Chrome is missing, because the Pixel profile then falls back to it), the Android SDK, adb and attached devices (or the emulators that could be started), Maestro, and Xcode on macOS (elsewhere iOS runs on CI).

With `--tools` it also starts each pinned driver MCP (`@playwright/mcp`, `@mobilenext/mobile-mcp`), lists its tools and checks that every tool the runners use (the `tools` lists in `drivers.json`) is there. A missing tool is a `FAIL`: the runners would break with that driver version. The first start of a driver that is not installed yet goes through `npx` and needs the network.

`WARN` items are optional or downloaded automatically on first use; offer to run the printed `fix` command if the user wants them now. Android, Maestro and Xcode are only needed for native platforms.
