---
description: Asking to test a flow across platforms starts the paritest qa skill. Workflows and subagents are kept out, so the case stops before a real run.
tags: [trigger, smoke]
runs: 2
max_turns: 4
disallowed_tools: [Agent, Workflow]
---
Test the login flow of my web app at http://localhost:8081 on desktop Chrome and on the iPhone profile, and show me where the two differ.
