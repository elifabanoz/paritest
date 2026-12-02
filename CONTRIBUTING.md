# Contributing to paritest

Thanks for helping. paritest is a Claude Code plugin; most of the code is **qa-core**, a TypeScript MCP server in [`plugins/paritest/servers/qa-core`](plugins/paritest/servers/qa-core). Start with [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Setup

Node.js >= 22.13 (qa-core uses the built-in `node:sqlite`).

```sh
cd plugins/paritest/servers/qa-core
npm ci
npm run check        # typecheck + tests + build
```

End-to-end tests drive real browsers through the pinned Playwright MCP. They are opt-in:

```sh
PARITEST_E2E=1 npx vitest run
```

Try your local plugin in Claude Code without installing it:

```sh
claude --plugin-dir ./plugins/paritest
claude plugin validate --strict ./plugins/paritest
```

### Plugin evals

[`plugins/paritest/evals/`](plugins/paritest/evals) checks the plugin's behaviour with `claude plugin eval`: that a test request starts the `qa` skill, that specs come out in the paritest DSL and get validated, that purchase specs stay in store sandboxes, and that an `Invalid Date` on one engine is called a defect. qa-core is replaced by a mock, so no browser or device starts. Each case also runs without the plugin, so the report shows what the plugin adds. A full run costs about $2 on your own Claude credential:

```sh
claude plugin eval ./plugins/paritest --allow-tools Write --no-publish -j 4
```

`--allow-tools Write` lets the spec-writing cases save their file. Cases never get a shell: on native Windows a shell grant needs WSL2. Results go to `plugins/paritest/evals/results/`, which git ignores.

## Rules of the road

- **Tests:** every new qa-core tool gets at least one test. Pure logic (parity rules, normalization) gets unit tests; anything that drives a browser goes behind `PARITEST_E2E`.
- **Commit the bundle:** users never build, so `plugins/paritest/servers/qa-core/dist/` is committed. Run `npm run build` and commit `dist/` with your change; CI fails if it is stale.
- **Pinned drivers:** driver MCPs are pinned in [`plugins/paritest/drivers.json`](plugins/paritest/drivers.json), never `@latest`. A pin bump is its own pull request, with the E2E tests run.
- **Roles stay separate:** runners record, they never judge; the oracle only sees evidence (never runner notes); `verdict_set` refuses verdicts without evidence. Changes that blur this need a design discussion first.
- **Safety:** navigation is limited to `allowedHosts`; nothing touches real payment methods; no secrets in the repo (sensitive options go through `userConfig` with `sensitive: true`).
- **Windows matters:** the main development machine is Windows. Build paths with `path`, and start `.cmd` shims only through a shell with validated arguments.
- **Demo app:** after changing `examples/demo-app` or `examples/specs`, run `node tools/build-demo.mjs` so the plugin's bundled demo matches.
- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `chore:`), small and focused.
- **Docs:** if you change an architectural decision, update `docs/ARCHITECTURE.md` in the same pull request.

## Licensing of contributions

paritest is licensed under [PolyForm Noncommercial 1.0.0](LICENSE.md) and is also offered under commercial licenses. To make that possible, contributors sign the [paritest Contributor License Agreement](docs/CLA.md) once, before their first pull request is merged: CLA Assistant asks for it in a comment on the pull request.

In short: **you keep the copyright** in your contribution, and you give the maintainer the right to license it under any terms, the noncommercial license and commercial licenses included. Read [the full text](docs/CLA.md) before you sign.
