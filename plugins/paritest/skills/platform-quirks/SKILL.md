---
name: platform-quirks
description: How paritest runners handle platform specifics - web profiles (desktop Chrome, iPhone WebKit emulation, Pixel Chrome emulation), common Playwright MCP calls, system dialogs, keyboards, WebViews and Expo builds. Use while executing or debugging a paritest spec on a browser or device.
user-invocable: false
---
# Platform quirks

## Web profiles (v0.1)

| Profile | Engine | Viewport | Notes |
|---|---|---|---|
| `web` = `web:desktop-chrome` | installed Google Chrome | 1280 wide | Mouse pointer, no touch events |
| `web:iphone-webkit` | Playwright WebKit, `iPhone 15` descriptor | 393 wide, DPR 3 | iPhone Safari user agent. **Not real iOS Safari.** Touch events and `pointer: coarse` are on, but `navigator.maxTouchPoints` is `0` |
| `web:pixel-chrome` | Installed Chrome (Playwright Chromium if Chrome is missing), `Pixel 7` descriptor | 412 wide | Android Chrome user agent, touch events, coarse pointer |

Each lease is a fresh in-memory browser profile: no cookies, storage or login carry over between targets or runs.

## Common Playwright MCP calls (pinned 0.0.86)

| Need | Call |
|---|---|
| Open a page | `browser_navigate { url }` |
| Click / tap | `browser_click { target: "getByTestId('id')" }` |
| Type | `browser_type { target, text }` (add `submit: true` to press Enter) |
| Read text | `browser_evaluate { target, function: "(el) => el.innerText" }` |
| Wait for an element | `browser_evaluate` with an in-page polling promise (see the web runner) |
| Accessibility tree | `browser_snapshot {}` (refs like `e7` also work as `target`) |
| Screenshot | `browser_take_screenshot { scale: "css" }` (never pass `filename`) |
| Screenshot + tree for a step | `driver_capture { leaseId, specId, stepId, phase }` (one qa-core call, both stored as evidence; `screenshot: false` for the tree only) |
| Find a locator for a ref | `browser_generate_locator { target: "e7" }` |
| Browser dialogs (alert/confirm) | `browser_handle_dialog { accept: true }` |

`target` accepts a snapshot ref or a Playwright locator: `getByTestId`, `getByLabel`, `getByRole('button', { name })`, `getByText`, CSS such as `[data-testid=x]`. Locators are strict: a locator that matches several elements is an error that lists the candidates.

## React Native Web

- RN `testID` renders as `data-testid`; `accessibilityLabel` as `aria-label`; `Pressable` with `accessibilityRole="button"` as `role="button"`.
- RN Web has no native `Alert`; apps draw their own dialogs, which are ordinary elements.

## Android (mobile-mcp, pinned 1.0.20)

- qa-core starts mobile-mcp in legacy robot mode (`MOBILEMCP_LEGACY_ROBOT=1`), so device ids are adb serials (`emulator-5554`). The gateway pins every call to the leased device; cloud-device tools are blocked.
- React Native `testID` becomes `resource-id` (listed as `id=`); `accessibilityLabel` becomes `content-desc` (`label=`).
- Element bounds are reported **already cut to the screen**. A control wider than the screen shows up ending exactly at the edge (e.g. `at=63,1160 size=1017x125` on a 1080-wide screen while its siblings end at 1017). Treat "touches one side edge while its siblings keep a margin" as `clipped`.
- `mobile_clear_app_data` is not available in legacy robot mode. For `fresh_install`, the runner terminates and relaunches the app; for a truly clean state, run `adb shell pm clear <appId>` before the run.
- Hermes (React Native's engine) does not parse `"2026-12-06 09:00:00 UTC"`-style date strings either: `new Date(...)` gives `Invalid Date`, as on Safari/WebKit.

## iOS (Maestro replays on macOS CI)

- iOS runs as an LLM-free Maestro replay on a macOS runner (`ci/github/paritest-ios.yml`); bring the results in with `run_import` (`format: "maestro"`, `platform: "ios"`).
- `testID` is the accessibility identifier (Maestro `id:`). The exporter omits `hideKeyboard` on iOS, where it is unreliable.
- The first flow on a cold simulator can lose the XCTest driver (`DeviceUnreachableException`); the template retries a failed flow once.
- WebKit emulation is not real iOS: layout breakpoints depend on the real device width (an iPhone Air is wider than the "iPhone 15" descriptor).
