# paritest plugin

Multi-agent QA across web, Android and iOS with cross-platform parity diffing.

## Install

```
/plugin install paritest --marketplace elifabanoz/paritest
```

Requires Node.js >= 22.13. Run `/paritest:doctor` to check your environment.

See the [repository README](../../README.md) and [architecture](../../docs/ARCHITECTURE.md).

## Development

qa-core source lives in `servers/qa-core/` (TypeScript). `servers/qa-core/dist/` is a committed bundle, so users never build; rebuild it with `npm run build` in that folder.
