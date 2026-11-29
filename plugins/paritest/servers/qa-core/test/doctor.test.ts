import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import pins from '../../../drivers.json' with { type: 'json' };
import { installBrowserCommand, requiredFolders } from '../src/driver/browsers.js';
import { installDirFor, parseSpec } from '../src/driver/install.js';
import { tempDir } from './helpers.js';

const doctor = path.join(import.meta.dirname, '..', '..', '..', 'scripts', 'doctor.mjs');
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

function run(env: Record<string, string>, args: string[] = []) {
  const r = spawnSync(process.execPath, [doctor, ...args], { env: { ...process.env, CLAUDE_PLUGIN_DATA: '', PARITEST_PLUGIN_DATA: '', ...env }, encoding: 'utf8' });
  return { out: r.stdout, code: r.status };
}

describe('doctor', () => {
  it('finds the driver where qa-core installs it and reports missing browsers with the pinned command', () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const dataDir = path.join(t.dir, 'data');
    const { name, version } = parseSpec(pins.web.package);
    const pkgDir = path.join(installDirFor(dataDir, pins.web.package), 'node_modules', ...name.split('/'));
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version }));

    const browsers = path.join(t.dir, 'browsers');
    // WebKit present, Chromium missing.
    for (const f of requiredFolders('webkit')) {
      mkdirSync(path.join(browsers, f), { recursive: true });
      writeFileSync(path.join(browsers, f, 'INSTALLATION_COMPLETE'), '');
    }
    const { out } = run({ CLAUDE_PLUGIN_DATA: dataDir, PLAYWRIGHT_BROWSERS_PATH: browsers });
    expect(out).toContain(`OK   Web driver: ${pins.web.package} installed`);
    expect(out).toMatch(/OK {3}Playwright webkit: r\d+ \(web:iphone-webkit\)/);
    expect(out).toContain(`WARN Playwright chromium: missing ${requiredFolders('chromium').join(', ')}`);
    expect(out).toContain(`fix: ${installBrowserCommand('chromium')}`);
  });

  it('is silent in quiet mode unless something blocks', () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const { out, code } = run({ PLAYWRIGHT_BROWSERS_PATH: path.join(t.dir, 'none') }, ['--quiet']);
    expect(code).toBe(0);
    expect(out).not.toMatch(/Playwright/);
  });
});
