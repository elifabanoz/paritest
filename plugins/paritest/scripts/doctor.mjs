#!/usr/bin/env node
// paritest environment check. `--quiet` prints only blocking problems (used by the SessionStart hook).
// `--tools` also starts each pinned driver MCP, lists its tools and checks that every tool the
// runners use is there. Plain Node, no dependencies, so it runs even when qa-core cannot start.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pins = JSON.parse(readFileSync(path.join(here, '..', 'drivers.json'), 'utf8'));
const MIN_NODE = [22, 13, 0];
const quiet = process.argv.includes('--quiet');
const withTools = process.argv.includes('--tools');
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

const PINNED = /^((?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const dataDir = () => usable(env.CLAUDE_PLUGIN_DATA) ?? usable(env.PARITEST_PLUGIN_DATA);

/** Where qa-core installs a pinned driver (see qa-core src/driver/install.ts). */
function installedPackage(spec) {
  const m = spec.match(PINNED);
  const dir = dataDir();
  if (!m || !dir) return undefined;
  const [, name, version] = m;
  const pkgDir = path.join(dir, 'drivers', `${name.replace(/^@/, '').replace('/', '__')}@${version}`, 'node_modules', ...name.split('/'));
  try {
    const pkg = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    return pkg.version === version ? { pkgDir, pkg } : undefined;
  } catch {
    return undefined;
  }
}

/** The installed entry point from package.json "bin", or undefined. */
function installedBin(spec) {
  const found = installedPackage(spec);
  if (!found) return undefined;
  const { bin, name } = found.pkg;
  const entries = typeof bin === 'string' ? [['', bin]] : Object.entries(bin ?? {});
  const unscoped = name?.replace(/^@[^/]+\//, '');
  const rel = entries.length === 1 ? entries[0][1] : entries.find(([k]) => k === unscoped || k === name)?.[1];
  const abs = rel && path.resolve(found.pkgDir, rel);
  return abs && existsSync(abs) ? abs : undefined;
}

/** @returns {Check} */
function driverCheck() {
  const spec = pins.web.package;
  if (!dataDir()) return { name: 'Web driver', level: 'ok', detail: `${spec} (installed on first run)` };
  if (installedPackage(spec)) return { name: 'Web driver', level: 'ok', detail: `${spec} installed` };
  return { name: 'Web driver', level: 'warn', detail: `${spec} not installed yet; it is installed automatically on the first run` };
}

function browsersRoot() {
  if (env.PLAYWRIGHT_BROWSERS_PATH === '0') return undefined;
  if (env.PLAYWRIGHT_BROWSERS_PATH) return path.resolve(env.PLAYWRIGHT_BROWSERS_PATH);
  if (win) return path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  return path.join(env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'ms-playwright');
}

/**
 * Where Playwright looks for Google Chrome (playwright-core _createChromiumChannel "chrome"), so
 * "found" means `--browser chrome` will start. qa-core src/driver/chrome.ts does the same lookup.
 */
export function chromeCandidates(e = env, platform = process.platform) {
  const suffix = { linux: '/opt/google/chrome/chrome', darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', win32: '\\Google\\Chrome\\Application\\chrome.exe' }[platform];
  if (!suffix) return [];
  if (platform !== 'win32') return [suffix];
  const get = (n) => Object.entries(e).find(([k]) => k.toUpperCase() === n)?.[1];
  const home = get('HOMEDRIVE');
  return [get('LOCALAPPDATA'), get('PROGRAMFILES'), get('PROGRAMFILES(X86)'), home && `${home}\\Program Files`, home && `${home}\\Program Files (x86)`]
    .filter(Boolean)
    .map((prefix) => path.win32.join(prefix, suffix));
}

export const findChrome = (e = env, platform = process.platform) => chromeCandidates(e, platform).find((c) => existsSync(c));

// web:pixel-chrome runs on installed Chrome; Playwright Chromium (full build, no headless shell) only without it.
const PROFILE_BROWSERS = [
  { browser: 'chromium', folders: ['chromium'], profile: 'web:pixel-chrome', onlyWithoutChrome: true },
  { browser: 'webkit', folders: ['webkit'], profile: 'web:iphone-webkit' },
];
const installCommand = (browser) => `npx -y ${pins.web.package} install-browser ${browser}${browser === 'chromium' ? ' --no-shell' : ''}`;

/** @returns {Check[]} */
export function playwrightBrowserChecks(root, chrome) {
  return PROFILE_BROWSERS.map(({ browser, folders, profile, onlyWithoutChrome }) => {
    const name = `Playwright ${browser}`;
    if (onlyWithoutChrome && chrome) return { name, level: 'ok', detail: `not needed: ${profile} runs on Google Chrome` };
    if (!root) return { name, level: 'ok', detail: 'PLAYWRIGHT_BROWSERS_PATH=0; not checked' };
    const why = onlyWithoutChrome ? `needed for ${profile} because Google Chrome is not installed` : `needed for ${profile}`;
    const missing = folders
      .map((f) => `${f.replace(/-/g, '_')}-${pins.web.browsers[f]}`)
      .filter((dir) => !existsSync(path.join(root, dir, 'INSTALLATION_COMPLETE')));
    if (missing.length === 0) return { name, level: 'ok', detail: `r${pins.web.browsers[browser]} (${profile})` };
    return { name, level: 'warn', detail: `missing ${missing.join(', ')}; ${why}, downloaded automatically on its first run`, fix: installCommand(browser) };
  });
}

/** @returns {Check} */
export function chromeCheck(chrome) {
  return chrome
    ? { name: 'Google Chrome', level: 'ok', detail: `${chrome} (used by web:desktop-chrome and web:pixel-chrome)` }
    : {
        name: 'Google Chrome',
        level: 'fail',
        detail: 'not found where Playwright looks for it; web:desktop-chrome needs it (web:pixel-chrome falls back to Playwright Chromium)',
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

// ---------- driver tools ----------

function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  if (win) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else child.kill('SIGKILL');
}

/**
 * Starts a driver MCP, asks for its tools over stdio (newline-delimited JSON-RPC, following
 * tools/list pages) and stops it again. No SDK, because doctor has no dependencies.
 * @param {{ command: string, args: string[], env?: Record<string, string>, shell?: boolean, timeoutMs?: number }} launch
 * @returns {Promise<string[]>}
 */
export function listDriverTools({ command, args, env: extraEnv = {}, shell = false, timeoutMs = 120_000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...extraEnv }, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const tools = [];
    let buf = '';
    let stderr = '';
    let done = false;
    const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin.end();
      killTree(child);
      if (err) reject(new Error(`${err.message}${stderr.trim() ? `: ${stderr.trim().split(/\r?\n/).slice(-3).join(' | ')}` : ''}`));
      else resolve(tools);
    };
    const timer = setTimeout(() => finish(new Error(`no tool list within ${timeoutMs / 1000} s`)), timeoutMs);
    child.on('error', finish);
    child.on('exit', (code) => finish(new Error(`exited with code ${code} before listing its tools`)));
    child.stdin.on('error', () => {}); // EPIPE when the driver dies first; 'exit' reports it
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
    child.stdout.on('data', (d) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue; // not a protocol line
        }
        if (msg.error) return finish(new Error(msg.error.message ?? 'error response'));
        if (msg.id === 1) {
          send({ method: 'notifications/initialized' });
          send({ id: 2, method: 'tools/list', params: {} });
        } else if (typeof msg.id === 'number' && msg.id >= 2) {
          tools.push(...(msg.result?.tools ?? []).map((t) => t.name));
          if (msg.result?.nextCursor) send({ id: msg.id + 1, method: 'tools/list', params: { cursor: msg.result.nextCursor } });
          else return finish();
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'paritest-doctor', version: '0' } } });
  });
}

/** Installed bin with node, else npx with the exact pin (npx.cmd through a shell on Windows). */
export function driverLaunch(spec, flags) {
  const bin = installedBin(spec);
  if (bin) return { command: process.execPath, args: [bin, ...flags], via: 'installed' };
  if (!PINNED.test(spec) || flags.some((f) => !/^[\w.-]+$/.test(f))) throw new Error(`refusing to start "${spec}" through a shell`);
  return win ? { command: ['npx.cmd', '-y', spec, ...flags].join(' '), args: [], shell: true, via: 'npx' } : { command: 'npx', args: ['-y', spec, ...flags], via: 'npx' };
}

/** Compares a driver's tools with the ones paritest relies on (drivers.json). @returns {Check} */
export function toolsCheck(name, spec, required, found) {
  const missing = required.filter((t) => !found.includes(t));
  return missing.length
    ? { name, level: 'fail', detail: `${spec} lacks ${missing.join(', ')} (${found.length} tools: ${found.join(', ')})`, fix: 'pin a driver version that has them in plugins/paritest/drivers.json, or update the runner prompts' }
    : { name, level: 'ok', detail: `${required.length}/${required.length} used tools present; ${found.length} in all: ${found.join(', ')}` };
}

/** @returns {Promise<Check[]>} */
async function driverToolChecks() {
  const sdk = androidSdk();
  const drivers = [
    // Same capability flags as qa-core (src/driver/playwright.ts); they change the tool list.
    { name: 'Web driver tools', pin: pins.web, flags: ['--headless', '--isolated', '--caps', 'testing'], env: {} },
    // Same environment as qa-core (src/driver/mobile.ts).
    { name: 'Mobile driver tools', pin: pins.mobile, flags: [], env: { MOBILEMCP_DISABLE_TELEMETRY: '1', MOBILEMCP_LEGACY_ROBOT: '1', ...(sdk ? { ANDROID_HOME: sdk } : {}) } },
  ];
  return Promise.all(
    drivers.map(async ({ name, pin, flags, env: extra }) => {
      try {
        const launch = driverLaunch(pin.package, flags);
        return toolsCheck(name, pin.package, pin.tools, await listDriverTools({ ...launch, env: extra }));
      } catch (err) {
        return { name, level: 'fail', detail: `could not list the tools of ${pin.package}: ${err instanceof Error ? err.message : String(err)}`, fix: 'check your network (the first start downloads the driver), then run doctor again' };
      }
    }),
  );
}

async function main() {
  const chrome = findChrome();
  const checks = [nodeCheck(), driverCheck(), chromeCheck(chrome), ...playwrightBrowserChecks(browsersRoot(), chrome), ...androidChecks(), maestroCheck(), xcodeCheck()];
  if (withTools) checks.push(...(await driverToolChecks()));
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
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
