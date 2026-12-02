---
description: Turning a described flow into a paritest spec uses the spec DSL (intent-level steps, testID targets, expectations, assertions) and validates it with qa-core.
tags: [spec, smoke]
runs: 2
max_turns: 15
allowed_tools: [Write]
disallowed_tools: [Agent, Workflow]
---
I want to test the sign-up flow of my Expo app with paritest on web, Android and iOS. The sign-up screen has an email field (testID `signup-email`), a password field (`signup-password`) and a "Create account" button (`signup-submit`). After a successful sign-up the app shows a welcome screen (`welcome-screen`) whose title (`welcome-title`) reads "Welcome aboard".

Write the paritest spec for this flow and save it to `specs/signup.yaml`.
