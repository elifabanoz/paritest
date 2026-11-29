---
name: qa
description: Test a web, Android or iOS app with paritest - run specs across platforms, explore for bugs, or replay regressions, and get a cross-platform parity report. Use when the user asks to test, QA or compare an app across platforms.
argument-hint: "[run|explore|regress] <what to test, e.g. the signup flow on http://localhost:3000>"
---
# paritest QA

> **Status:** stub (M0). Entry point that starts the `run`, `explore` or `regress` workflow, with a sequential subagent fallback when workflows are unavailable. Lands in M1/M2; see docs/ARCHITECTURE.md §8.

Request: $ARGUMENTS
