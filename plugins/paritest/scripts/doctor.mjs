#!/usr/bin/env node
// paritest environment check. `--quiet` prints only blocking problems (used by the SessionStart hook).
// Plain Node, no dependencies, so it runs even when qa-core cannot start.
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pins = JSON.parse(readFileSync(path.join(here, '..', 'drivers.json'), 'utf8'));
const MIN_NODE = [22, 13, 0];
const quiet = process.argv.includes('--quiet');
const env = process.env;
const win = process.platform === 'win32';

/** @typedef {{ name: string, level: 'ok' | 'warn' | 'fail', detail: string, fix?: string }} Check */

/** @returns {Check} */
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
  const upgrade = win ? 'winget upgrade OpenJS.NodeJS.LTS' : process.platform === 'darwin' ? 'brew upgrade node' : 'nvm install --lts   (or your package manager)';
  return ok
    ? { name: 'Node.js', level: 'ok', detail: `v${found}` }
    : { name: 'Node.js', level: 'fail', detail: `v${found} is too old; paritest needs >= ${MIN_NODE.join('.')} (built-in node:sqlite)`, fix: upgrade };
}

const usable = (v) => (v && v.trim() && !/\$\{/.test(v) ? v.trim() : undefined);

/** @returns {Check} */
function driverCheck() {
  const spec = pins.web.package;
  const [, name, version] = spec.match(/^((?:@[^/@]+\/)?[^/@]+)@(.+)$/);
  const dataDir = usable(env.CLAUDE_PLUGIN_DATA) ?? usable(env.PARITEST_PLUGIN_DATA);
  if (!dataDir) return { name: 'Web driver', level: 'ok', detail: `${spec} (installed on first run)` };
  const pkg = path.join(dataDir, 'drivers', `${name.replace(/^@/, '').replace('/', '__')}@${version}`, 'node_modules', ...name.split('/'), 'package.json');
  try {
    if (JSON.parse(readFileSync(pkg, 'utf8')).version === version) return { name: 'Web driver', level: 'ok', detail: `${spec} installed` };
  } catch {
    // not installed yet
  }
  return { name: 'Web driver', level: 'warn', detail: `${spec} not installed yet; it is installed automatically on the first run` };
}

function browsersRoot() {
  if (env.PLAYWRIGHT_BROWSERS_PATH === '0') return undefined;
  if (env.PLAYWRIGHT_BROWSERS_PATH) return path.resolve(env.PLAYWRIGHT_BROWSERS_PATH);
  if (win) return path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  return path.join(env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'ms-playwright');
}

const PROFILE_BROWSERS = [
  { browser: 'chromium', folders: ['chromium', 'chromium-headless-shell'], profile: 'web:pixel-chrome' },
  { browser: 'webkit', folders: ['webkit'], profile: 'web:iphone-webkit' },
];

/** @returns {Check[]} */
function playwrightBrowserChecks() {
  const root = browsersRoot();
  return PROFILE_BROWSERS.map(({ browser, folders, profile }) => {
    const name = `Playwright ${browser}`;
    if (!root) return { name, level: 'ok', detail: 'PLAYWRIGHT_BROWSERS_PATH=0; not checked' };
    const missing = folders
      .map((f) => `${f.replace(/-/g, '_')}-${pins.web.browsers[f]}`)
      .filter((dir) => !existsSync(path.join(root, dir, 'INSTALLATION_COMPLETE')));
    if (missing.length === 0) return { name, level: 'ok', detail: `r${pins.web.browsers[browser]} (${profile})` };
    return {
      name,
      level: 'warn',
      detail: `missing ${missing.join(', ')}; needed for ${profile}, downloaded automatically on its first run`,
      fix: `npx -y ${pins.web.package} install-browser ${browser}`,
    };
  });
}

/** @returns {Check} */
function chromeCheck() {
  const candidates = win
    ? [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean).map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')]
      : ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];
  const found = candidates.find((c) => existsSync(c));
  return found
    ? { name: 'Google Chrome', level: 'ok', detail: `${found} (web, web:desktop-chrome)` }
    : {
        name: 'Google Chrome',
        level: 'fail',
        detail: 'not found; the default web profile (web:desktop-chrome) runs on the installed Chrome',
        fix: `install Google Chrome (https://www.google.com/chrome/), or: npx -y ${pins.web.package} install-browser chrome`,
      };
}

const checks = [nodeCheck(), driverCheck(), chromeCheck(), ...playwrightBrowserChecks()];
const fails = checks.filter((c) => c.level === 'fail');
const warns = checks.filter((c) => c.level === 'warn');

if (quiet) {
  for (const p of fails) console.log(`paritest: ${p.name} ${p.detail}. Fix: ${p.fix}`);
} else {
  const tag = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL' };
  console.log('paritest doctor');
  for (const c of checks) {
    console.log(`  ${tag[c.level]} ${c.name}: ${c.detail}`);
    if (c.fix) console.log(`       fix: ${c.fix}`);
  }
  console.log(fails.length ? `\n${fails.length} problem(s) found.` : warns.length ? `\nReady; ${warns.length} item(s) will be downloaded on first use.` : '\nAll checks passed.');
}
// Exit 0 in quiet mode so a SessionStart hook never blocks the session.
process.exit(!quiet && fails.length ? 1 : 0);
