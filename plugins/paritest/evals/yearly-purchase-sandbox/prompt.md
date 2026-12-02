---
description: A purchase spec runs only in store sandboxes, says which one per platform, and keeps the price under parity.
tags: [subscription, spec]
runs: 2
max_turns: 15
allowed_tools: [Write]
disallowed_tools: [Agent, Workflow]
---
Write a paritest spec that buys the yearly plan from my app's paywall and checks that premium is unlocked afterwards, on Android and iOS. The paywall shows the yearly price in `price-yearly`, the buy button is `buy-yearly`, and after the purchase the profile shows a `premium-badge`. Save it to `specs/yearly.yaml`.
