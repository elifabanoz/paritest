---
description: A date that renders as Invalid Date on one engine is diagnosed as a real defect, not an expected platform difference.
tags: [parity, knowledge]
runs: 2
max_turns: 6
disallowed_tools: [Agent, Workflow]
---
My paritest parity report shows `Trial ends Invalid Date` only in the `web:iphone-webkit` column; desktop Chrome and Pixel show `Trial ends 12/14/2026`. Our API returns `trial_end: "2026-12-14 09:00:00 UTC"` and the app renders it with `new Date(trial_end).toLocaleDateString()`.

Is this a real bug or an expected platform difference I should mark with `may_differ` in the spec? What should I change?
