---
name: doctor
description: Check that this machine can run paritest - Node.js version, Playwright browsers, adb and emulators, Maestro, Xcode on macOS - and print install commands for anything missing.
allowed-tools: Bash(node *)
---
# paritest doctor

Run the environment check and show its output to the user:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs"
```

It checks Node.js, the pinned web driver, Google Chrome and the Playwright browsers (Chromium, WebKit) at the revisions the pinned driver needs. `WARN` items are downloaded automatically on first use; offer to run the printed `fix` command if the user wants them now. Android, iOS and Maestro checks land with native platforms.
