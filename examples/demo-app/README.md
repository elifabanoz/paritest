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

**Paywall**: `paywall`, `paywall-close`, `plan-monthly`, `plan-monthly-price`
("$4.99 / month"), `plan-monthly-trial` ("7-day free trial"), `plan-yearly`,
`plan-yearly-price` ("$39.99 / year"), `restore-purchases`, `restore-result`.

**Sandbox purchase confirm** (after tapping a plan): `purchase-confirm`,
`purchase-confirm-message`, `purchase-confirm-ok`, `purchase-confirm-cancel`.
Confirming returns to Home with `premium-badge` visible.

## Layout

```
App.tsx                  state-based screen switch (login / home / paywall)
src/auth.ts              local credential check and error messages
src/plans.ts             paywall plan catalogue (display strings only)
src/screens/*.tsx        one file per screen
src/components/Button.tsx
src/theme.ts
```

Screen-level logic and display data live in small modules so platform-specific
behaviour can be introduced in one place when needed.

See `../specs/login.yaml` for a paritest spec that drives the login flow.
