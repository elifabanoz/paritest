---
name: subscription-testing
description: Ready-made paritest spec patterns and sandbox guidance for subscription and in-app purchase flows - paywall, monthly and yearly purchase, free trial, restore, access after cancel or reinstall - on Google Play, StoreKit and web payment test modes, with the parity checks that matter for paywalls. Use when testing paywalls, purchases or subscriptions.
user-invocable: false
---
# Subscription testing with paritest

**Never use real payment methods.** Every purchase step runs in a store sandbox or a payment provider's test mode, and says which one in `platform_overrides`. If a sandbox is not set up, stop at the confirmation sheet and record the step as blocked with the reason; do not improvise.

## Sandboxes

| Platform | Use | Notes |
|---|---|---|
| Android | Google Play **license testers** (Play Console → Settings → License testing) and the test cards Play shows them | The tester account must be signed in on the device. Test subscriptions renew every few minutes. |
| iOS | **StoreKit configuration file** in Xcode for simulators; **Sandbox Apple ID** for devices | Simulators cannot use the real App Store sandbox; use a StoreKit config. Sandbox renewals are accelerated. |
| Web | the payment provider's **test mode** and its published test cards (e.g. Stripe `4242 4242 4242 4242`) | Test-mode keys only; the app must point at test mode for the run. |
| RevenueCat | a **Test Store** or sandbox environment | Check that the entitlement in the RevenueCat dashboard is the sandbox one. |

## Spec patterns
Start from the demo's `${CLAUDE_PLUGIN_ROOT}/demo/specs/paywall.yaml`. Typical specs:

1. **Paywall shows the offer**: open the paywall; observe each plan's price (`type: price`), trial text, plan order, restore button (`type: visibility`), terms and privacy links (`presence`). Assertion: every plan shows a price and the legal links are present.
2. **Monthly / yearly purchase**: select the plan, confirm in the sandbox (`platform_overrides` per store), expect the premium badge or entitlement screen (`timeout_ms` 20000+). Assertion: premium content opens.
3. **Free trial start**: purchase a plan with a trial; observe the trial end date (`type: date`). Assertion: the trial end date is shown and in the future.
4. **Restore**: fresh install, sign in, tap restore; expect the result text. Assertion: an existing purchase is restored, or "no purchases found" is reported, never silence.
5. **Access after cancel / after reinstall**: cancel in the sandbox (or reinstall with `fresh_install: true`), reopen; observe whether premium is still active until the period ends.

## Parity checks that matter

```yaml
parity:
  compare: [monthly_price, yearly_price, trial_text, plan_order, restore_button, terms_link, privacy_link, status]
  expected_differences:
    - key: monthly_price
      rule: same_currency_and_tier
      reason: "Store prices are set per platform and country; currency and billing period must match"
    - key: restore_button
      platforms: [web]
      rule: may_be_absent
      reason: "On web, purchases are restored through the account, not a button"
```

Do not use `may_differ` for prices or trial texts: a missing or garbled price on one platform is exactly what parity is for. Typical real defects these catch: a price that does not render on one platform, a trial length that differs between stores, a date that formats as "Invalid Date" on one engine, a restore button cut off on small screens, legal links missing in one build.
