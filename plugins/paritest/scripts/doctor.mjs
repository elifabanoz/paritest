#!/usr/bin/env node
// paritest environment check. `--quiet` prints only blocking problems (used by the SessionStart hook).
// Plain Node, no dependencies, so it runs even when qa-core cannot start.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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

function androidSdk() {
  const home = os.homedir();
  const candidates = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    win ? path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Android', 'Sdk') : undefined,
    process.platform === 'darwin' ? path.join(home, 'Library', 'Android', 'sdk') : path.join(home, 'Android', 'Sdk'),
  ].filter(Boolean);
  return candidates.find((c) => existsSync(path.join(c, 'platform-tools')));
}

/** Android is optional: problems here are warnings, never failures. */
function androidChecks() {
  const sdk = androidSdk();
  if (!sdk) {
    return [{ name: 'Android SDK', level: 'warn', detail: 'not found (only needed for the android platform)', fix: 'install Android Studio, or set ANDROID_HOME to your SDK folder' }];
  }
  const out = [{ name: 'Android SDK', level: 'ok', detail: sdk }];
  const adb = path.join(sdk, 'platform-tools', win ? 'adb.exe' : 'adb');
  let devices = [];
  try {
    devices = execFileSync(adb, ['devices'], { encoding: 'utf8', timeout: 10000, windowsHide: true })
      .split(/\r?\n/).slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[1] === 'device').map((p) => p[0]);
  } catch {
    out.push({ name: 'adb', level: 'warn', detail: `could not run ${adb}`, fix: 'install "Android SDK Platform-Tools" with the SDK manager' });
    return out;
  }
  let avds = [];
  try {
    avds = readdirSync(path.join(env.ANDROID_AVD_HOME ?? path.join(os.homedir(), '.android', 'avd'))).filter((n) => n.endsWith('.ini')).map((n) => n.slice(0, -4));
  } catch {
    // no AVD folder
  }
  out.push(
    devices.length
      ? { name: 'Android devices', level: 'ok', detail: devices.join(', ') }
      : {
          name: 'Android devices',
          level: 'warn',
          detail: `none attached${avds.length ? `; emulators available: ${avds.join(', ')}` : ''}`,
          fix: avds.length ? `"${path.join(sdk, 'emulator', win ? 'emulator.exe' : 'emulator')}" -avd ${avds[0]}` : 'create an emulator in Android Studio (Device Manager) or connect a phone with USB debugging',
        },
  );
  return out;
}

/** Maestro replays Android (and, on CI, iOS) specs without an LLM. Optional. */
function maestroCheck() {
  const bin = path.join(os.homedir(), '.maestro', 'bin', win ? 'maestro.bat' : 'maestro');
  return existsSync(bin)
    ? { name: 'Maestro', level: 'ok', detail: bin }
    : {
        name: 'Maestro',
        level: 'warn',
        detail: 'not installed (only needed for LLM-free Android replays)',
        fix: win ? 'see https://docs.maestro.dev/getting-started/installing-maestro/windows' : 'curl -fsSL "https://get.maestro.mobile.dev" | bash',
      };
}

/** iOS simulators need Xcode; on other systems iOS runs on CI. */
function xcodeCheck() {
  if (process.platform !== 'darwin') return { name: 'iOS', level: 'ok', detail: 'runs on CI (macOS runner, .github/workflows/paritest-ios.yml)' };
  try {
    const p = execFileSync('xcode-select', ['-p'], { encoding: 'utf8', timeout: 5000 }).trim();
    return { name: 'Xcode', level: 'ok', detail: p };
  } catch {
    return { name: 'Xcode', level: 'warn', detail: 'not found (only needed for local iOS simulators)', fix: 'install Xcode from the App Store, then: xcode-select --install' };
  }
}

const checks = [nodeCheck(), driverCheck(), chromeCheck(), ...playwrightBrowserChecks(), ...androidChecks(), maestroCheck(), xcodeCheck()];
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
  console.log(fails.length ? `\n${fails.length} problem(s) found.` : warns.length ? `\nReady, with ${warns.length} warning(s) above.` : '\nAll checks passed.');
}
// Exit 0 in quiet mode so a SessionStart hook never blocks the session.
process.exit(!quiet && fails.length ? 1 : 0);
