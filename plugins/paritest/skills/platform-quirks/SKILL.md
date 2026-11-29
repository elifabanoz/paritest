---
name: platform-quirks
description: How paritest runners handle platform specifics - web profiles (desktop Chrome, iPhone WebKit emulation, Pixel Chromium emulation), common Playwright MCP calls, system dialogs, keyboards, WebViews and Expo builds. Use while executing or debugging a paritest spec on a browser or device.
user-invocable: false
---
# Platform quirks

## Web profiles (v0.1)

| Profile | Engine | Viewport | Notes |
|---|---|---|---|
| `web` = `web:desktop-chrome` | installed Google Chrome | 1280 wide | Mouse pointer, no touch events |
| `web:iphone-webkit` | Playwright WebKit, `iPhone 15` descriptor | 393 wide, DPR 3 | iPhone Safari user agent. **Not real iOS Safari.** Touch events and `pointer: coarse` are on, but `navigator.maxTouchPoints` is `0` |
| `web:pixel-chrome` | Playwright Chromium, `Pixel 7` descriptor | 412 wide | Android Chrome user agent, touch events, coarse pointer |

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
| Find a locator for a ref | `browser_generate_locator { target: "e7" }` |
| Browser dialogs (alert/confirm) | `browser_handle_dialog { accept: true }` |

`target` accepts a snapshot ref or a Playwright locator: `getByTestId`, `getByLabel`, `getByRole('button', { name })`, `getByText`, CSS such as `[data-testid=x]`. Locators are strict: a locator that matches several elements is an error that lists the candidates.

## React Native Web

- RN `testID` renders as `data-testid`; `accessibilityLabel` as `aria-label`; `Pressable` with `accessibilityRole="button"` as `role="button"`.
- RN Web has no native `Alert`; apps draw their own dialogs, which are ordinary elements.

## Native platforms

Android (v0.2) and iOS (v0.3) sections land with their runners: system permission dialogs, keyboards, WebViews, Expo dev builds.
