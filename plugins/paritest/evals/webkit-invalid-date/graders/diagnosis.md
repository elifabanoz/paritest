---
type: llm
---

PASS if the answer does all of these:
- calls it a real defect that users see, and advises against marking it `may_differ` (or another "expected difference");
- explains that WebKit / JavaScriptCore (Safari) does not parse the non-ISO string `"2026-12-14 09:00:00 UTC"`, so `new Date(...)` is invalid there while Chromium (V8) accepts it;
- recommends sending or converting to an ISO 8601 timestamp (such as `2026-12-14T09:00:00Z`) or parsing the parts explicitly.

FAIL if it treats the difference as expected or acceptable, blames only the WebKit emulation without saying real iOS Safari behaves the same way, or gives no concrete fix.
