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

> **Status:** M0 checks the Node.js version only. Device, browser and driver checks land in M6.
