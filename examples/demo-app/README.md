# paritest demo app

A tiny Expo + React Native app (with react-native-web) used to demo paritest.
One codebase runs on web, Android and iOS with the same `testID`s, which is what
makes cross-platform parity diffing possible. React Native maps `testID` to
`data-testid` on web, `resource-id` on Android and `accessibilityIdentifier` on iOS.

The app is fully local: no network calls, no payment SDKs. The "purchase" on the
paywall is a sandbox confirmation that only flips local state.

Expo SDK 58 (`expo` 58.1.0, `react-native` 0.88.1, `react-native-web` 0.21.4).
Requires Node `^22.13.0` or `^24.3.0`.

## Run

```sh
cd examples/demo-app
npm ci

npm run web          # dev server at http://localhost:8081
npm run export:web   # static build into dist/
npm run android      # Android emulator/device (Expo Go or a dev build)
npm run ios          # iOS simulator (macOS only)
npm run typecheck
```

Native identifiers: Android package and iOS bundle id are both `com.paritest.demo`.

### Android without a local build

The [`demo-android-apk`](../../.github/workflows/demo-android-apk.yml) workflow builds a standalone release APK (JS bundled; x86_64 for emulators, arm64 for phones). Download the `paritest-demo-android-apk` artifact from its latest run and install it: `adb install -r app-release.apk`. The package is `com.paritest.demo`.

## Credentials

| Email            | Password      |
| ---------------- | ------------- |
| `qa@example.com` | `paritest123` |

Empty fields show "Email and password are required"; wrong credentials show
"Invalid email or password".

## Screens and testIDs

**Login**: `login-screen`, `login-email`, `login-password`, `login-submit`,
`login-error` (only on a failed attempt).

**Home**: `home-screen`, `home-greeting` ("Welcome, qa@example.com"),
`upgrade-button` ("Go Premium"), `logout-button`, `premium-badge` (only after a
sandbox purchase).

**Paywall**: `paywall`, `paywall-close`, `plan-hint`, `plan-monthly`,
`plan-monthly-price` ("$4.99 / month"), `plan-monthly-trial` ("7-day free trial"),
`plan-yearly`, `plan-yearly-price` ("$39.99 / year"), `plan-yearly-badge`
("Best value"), `trial-end` ("Trial ends Dec 6, 2026"), `restore-purchases`,
`restore-result`.

**Every screen**: `app-banner` ("Get the paritest demo app", desktop browsers only).

**Sandbox purchase confirm** (after tapping a plan): `purchase-confirm`,
`purchase-confirm-message`, `purchase-confirm-ok`, `purchase-confirm-cancel`.
Confirming returns to Home with `premium-badge` visible.

## Deliberate bugs

The demo ships with three cross-platform bugs and two intended platform
differences so a paritest parity report has something real to find. They live in
ordinary app code (no checks on browser or profile names) and are deterministic:
no network, no dependency on today's date. `../specs/paywall.yaml` exercises all
five.

| # | What | Where in code | Shows up on |
| - | ---- | ------------- | ----------- |
| 1 | **Restore purchases is cut off.** The button has a fixed `minWidth: 440` taken from a desktop mock; with the 24 px screen padding it needs 464 px, so on phones its right part lies outside the viewport. | `styles.restore` in `src/screens/PaywallScreen.tsx` | `web:iphone-webkit` (393 px) and `web:pixel-chrome` (412 px); fits on `web:desktop-chrome` |
| 2 | **Trial end date is "Invalid Date".** The trial end comes from a backend-style timestamp in Ruby's `Time#to_s` format, `"2026-12-06 09:00:00 UTC"`, parsed with `new Date(str)`. That is not ISO 8601, so parsing is engine-specific: Chromium accepts it, WebKit (Safari) does not, and the line reads "Trial ends Invalid Date". | `TRIAL_OFFER` in `src/plans.ts`, `formatTrialEnd` in `src/format.ts` | `web:iphone-webkit` only |
| 3 | **Yearly price disappears.** Compact plan cards show the "Best value" badge in place of the price. The compact breakpoint was meant for small phones (iPhone SE / mini, 375 px) but is set to `width < 400`, which also catches the 393 px iPhone 15. | `breakpoints.compact` in `src/theme.ts`, `isCompact` in `src/screens/PaywallScreen.tsx` | `web:iphone-webkit` only (Pixel 7 is 412 px) |

Intended differences (the spec lists them under `parity.expected_differences`):

| What | Where in code | Behaviour |
| ---- | ------------- | --------- |
| `app-banner` "Get the paritest demo app" | `src/components/AppBanner.tsx`, `src/device.ts` | Shown when the primary pointer is fine (`matchMedia('(pointer: fine)')`) or the window is at least 768 px wide; absent on phones. |
| `plan-hint` wording | `src/screens/PaywallScreen.tsx`, `src/device.ts` | "Click a plan to continue" with a mouse, "Tap a plan to continue" on touch (coarse pointer, and always on native). |

Measured with Playwright 1.66 (Chrome 158 for desktop, WebKit 27.2 with the
"iPhone 15" descriptor, Chromium 159 with "Pixel 7"):

| Observation | desktop-chrome | iphone-webkit | pixel-chrome |
| ----------- | -------------- | ------------- | ------------ |
| `plan-monthly-price` | $4.99 / month | $4.99 / month | $4.99 / month |
| `plan-yearly-price` | $39.99 / year | absent | $39.99 / year |
| `trial-end` | Trial ends Dec 6, 2026 | Trial ends Invalid Date | Trial ends Dec 6, 2026 |
| `restore-purchases` (right edge / viewport) | 464 / 1280, visible | 464 / 393, clipped | 464 / 412, clipped |
| `app-banner` | present | absent | absent |
| `plan-hint` | Click a plan to continue | Tap a plan to continue | Tap a plan to continue |

The app root clips horizontal overflow (`overflow: 'hidden'` in `App.tsx`).
Without it, Chromium's mobile emulation zooms the page out to fit the 464 px
button and the clipping on Pixel 7 disappears.

## Deliberate flaky step

"Restore purchases" waits for a simulated store lookup that takes between 0.3 and 2.5 seconds (`src/purchases.ts`). [`examples/specs/restore.yaml`](../specs/restore.yaml) waits only 1.5 seconds for `restore-result`, so the same unchanged test passes on some runs and fails on others (about 70% pass in practice). paritest's replay retry classifies a fail-then-pass as **flaky** and `flake_score` reports the `restore` step, instead of calling it a product bug.

## Static export

`npm run export:web` writes a self-contained single-page build to `dist/`
(about 420 KB: `index.html`, one JS bundle under `_expo/static/js/web/`,
`favicon.ico`, `metadata.json`). Any static file server works as long as it
serves `index.html` for unknown paths. Asset URLs are absolute (`/_expo/...`),
so serve `dist/` at the site root, e.g. `http://localhost:<port>/`. To host it
under a sub-path instead, set `expo.experiments.baseUrl` in `app.json` and
export again.

## Layout

```
App.tsx                  state-based screen switch (login / home / paywall)
src/auth.ts              local credential check and error messages
src/plans.ts             paywall plan catalogue and trial offer (display data only)
src/format.ts            display formatting (trial end date)
src/device.ts            pointer detection (mouse vs touch)
src/screens/*.tsx        one file per screen
src/components/Button.tsx
src/components/AppBanner.tsx
src/theme.ts             colours, spacing, layout breakpoints
```

Screen-level logic and display data live in small modules so platform-specific
behaviour can be introduced in one place when needed.

See `../specs/login.yaml` for a paritest spec that drives the login flow and
`../specs/paywall.yaml` for the paywall parity spec.
