# paritest plugin

Multi-agent QA across web, Android and iOS with cross-platform parity diffing.

## Install

```
/plugin install paritest --marketplace elifabanoz/paritest
```

Requires Node.js >= 22.13 and Google Chrome. On the first run paritest installs its pinned browser driver into the plugin data folder and downloads WebKit for the iPhone profile into the Playwright cache (the desktop and Pixel profiles run on installed Chrome; the Pixel profile downloads Playwright Chromium only if Chrome is missing); later runs reuse it. Run `/paritest:doctor` to check your environment.

See the [repository README](../../README.md) and [architecture](../../docs/ARCHITECTURE.md).

## Development

qa-core source lives in `servers/qa-core/` (TypeScript). `servers/qa-core/dist/` is a committed bundle, so users never build; rebuild it with `npm run build` in that folder.
