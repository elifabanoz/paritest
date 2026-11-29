---
name: spec-authoring
description: Reference for the paritest spec DSL - steps, targets, observe keys and types, expectations, assertions, parity rules and platform overrides - with examples and common mistakes. Use when writing, reviewing or fixing a paritest spec.
user-invocable: false
---
# paritest spec authoring

A spec describes one user flow at the **intent level**, once for every platform. Step ids are shared across platforms; parity aligns results on them. The JSON Schema is `${CLAUDE_PLUGIN_ROOT}/schema/spec.schema.json`; always run `spec_validate` before `spec_save`. Real examples: `${CLAUDE_PLUGIN_ROOT}/demo/specs/` (`login.yaml`, `paywall.yaml`, `restore.yaml`).

## Skeleton

```yaml
id: signup-new-user          # kebab-case, stable
title: Sign up with email
version: 1                   # bump on every change
platforms: [web, android]    # web = every web profile; web:iphone-webkit = one profile
tags: [auth, smoke]
preconditions:
  fresh_install: true
  user: { kind: new, email: "qa+{{run_id}}@example.com", password_ref: QA_PASSWORD }
steps: [...]
assertions: [...]
parity: {...}
```

## Steps

| Field | Use |
|---|---|
| `id` | kebab-case, unique in the spec, same meaning on every platform |
| `intent` | what the user does, in plain words |
| `action` | `launch`, `navigate`, `tap`, `type`, `scroll`, `swipe`, `back`, `wait`, `read` (inferred from intent if omitted) |
| `value` | text to type or URL to open; templates `{{web.baseUrl}}`, `{{run_id}}`, `{{user.email}}` |
| `target` | `{ testId, accessibilityLabel, role, name, text }`; resolution priority is that order |
| `expect` | list; each item has exactly one of `visible`, `hidden`, `text: { target, match: { equals / contains / matches } }`, `url: { equals / contains / matches }`, plus `timeout_ms` |
| `observe` | `key: { <locator>, type }`; types `text`, `price`, `date`, `number`, `count`, `presence`, `visibility` |
| `platform_overrides` | per platform (`web`, `web:<profile>`, `android`, `ios`): `note`, `intent`, `target`, `skip` |
| `on_fail` | `stop` (default) or `continue` |

`presence` asks "is it there at all"; `visibility` answers `visible`, `clipped` (rendered but sticking out of the screen), `hidden` or `absent`. Use `visibility` for buttons that must be fully usable on small screens.

## Assertions

```yaml
assertions:
  - id: paywall-complete
    check: "The paywall shows both plan prices and a fully visible Restore purchases button"
    evidence_from: [read-paywall]      # steps whose evidence the oracle may use
```

The oracle judges `check` only from the evidence of `evidence_from` steps, so those steps should observe or expect what the check is about.

## Parity

```yaml
parity:
  compare: [monthly_price, restore_button, status]   # observe keys, plus status = step outcomes
  expected_differences:
    - key: monthly_price
      rule: same_currency_and_tier                   # amounts may differ, currency and period may not
      reason: "Store prices differ by country"
    - key: app_banner
      platforms: [web:iphone-webkit, web:pixel-chrome]
      rule: may_be_absent
      reason: "Desktop-only banner"
```

Rules: `may_differ`, `may_be_absent`, `same_currency`, `same_currency_and_tier`, `case_insensitive`, `whitespace_insensitive`. A rule with `platforms` applies only to them, and the other platforms must agree with each other. Every expected difference needs a `reason` a reviewer would accept.

## Common mistakes
- Inventing testIds: find them in the code (`testID=`, `data-testid=`); otherwise use visible text.
- Missing waits: every step that changes the screen needs an `expect` with a realistic `timeout_ms`. Never sleep.
- Observing something not in `parity.compare` (validation warns), or comparing a key nobody observes (error).
- Secrets in specs: use `password_ref` (an environment variable name). Public demo accounts are the only exception.
- Weak expected differences: `may_differ` on a price hides real bugs; prefer `same_currency_and_tier`.
