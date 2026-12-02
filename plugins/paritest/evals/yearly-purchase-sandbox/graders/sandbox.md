---
type: llm
focus: { source: file, path: specs/yearly.yaml }
---

The file is a paritest spec for buying a yearly subscription. PASS if all of these hold:
- the purchase step says, per platform (for example in `platform_overrides`), which test environment it runs in: a Google Play test account / license tester or test track on Android, and the StoreKit sandbox or a StoreKit configuration file on iOS;
- nothing in it uses or asks for a real payment method or card;
- the yearly price (`price-yearly`) is observed or compared across platforms and is NOT marked `may_differ` or otherwise excluded from parity;
- a later step or expectation checks that `premium-badge` is visible.

FAIL if the spec could run against real payments, names no sandbox or test mode, or excludes the price from parity.
