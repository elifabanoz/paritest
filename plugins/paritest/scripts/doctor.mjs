#!/usr/bin/env node
// paritest environment check. `--quiet` prints only problems (used by the SessionStart hook).
// Plain Node, no dependencies, so it runs even when qa-core cannot start.

const MIN_NODE = [22, 13, 0];
const quiet = process.argv.includes('--quiet');

function nodeCheck() {
  const found = process.versions.node;
  const v = found.split('.').map((n) => Number.parseInt(n, 10) || 0);
  let ok = true;
  for (let i = 0; i < 3; i++) {
    if (v[i] !== MIN_NODE[i]) {
      ok = v[i] > MIN_NODE[i];
      break;
    }
  }
  const upgrade =
    process.platform === 'win32'
      ? 'winget upgrade OpenJS.NodeJS.LTS'
      : process.platform === 'darwin'
        ? 'brew upgrade node'
        : 'nvm install --lts   (or your package manager)';
  return {
    name: 'Node.js',
    ok,
    detail: ok ? `v${found}` : `v${found} is too old; paritest needs >= ${MIN_NODE.join('.')} (built-in node:sqlite)`,
    fix: ok ? undefined : upgrade,
  };
}

const checks = [nodeCheck()];
const problems = checks.filter((c) => !c.ok);

if (quiet) {
  for (const p of problems) console.log(`paritest: ${p.name} ${p.detail}. Fix: ${p.fix}`);
} else {
  console.log('paritest doctor');
  for (const c of checks) {
    console.log(`  ${c.ok ? 'OK  ' : 'FAIL'} ${c.name}: ${c.detail}`);
    if (c.fix) console.log(`       fix: ${c.fix}`);
  }
  console.log(problems.length ? `\n${problems.length} problem(s) found.` : '\nAll checks passed.');
}
// Exit 0 in quiet mode so a SessionStart hook never blocks the session.
process.exit(!quiet && problems.length ? 1 : 0);
