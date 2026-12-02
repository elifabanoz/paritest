import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { chromeCandidates, findChrome } from '../src/driver/chrome.js';
import { createPlaywrightFactory, playwrightFlags } from '../src/driver/playwright.js';
import { resolveWebBrowser } from '../src/driver/profiles.js';

const doctor = path.join(import.meta.dirname, '..', '..', '..', 'scripts', 'doctor.mjs');
const winEnv = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', ProgramFiles: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', HOMEDRIVE: 'D:' };

describe('Google Chrome lookup', () => {
  it('tries the same places as Playwright, in its order', () => {
    expect(chromeCandidates(winEnv, 'win32')).toEqual([
      'C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'D:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'D:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ]);
    expect(chromeCandidates({}, 'linux')).toEqual(['/opt/google/chrome/chrome']);
    expect(chromeCandidates({}, 'darwin')).toEqual(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']);
    expect(findChrome(winEnv, 'win32', (p) => p.startsWith('C:\\Program Files (x86)'))).toBe('C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe');
    expect(findChrome(winEnv, 'win32', () => false)).toBeUndefined();
  });

  it('is the same lookup in doctor', async () => {
    const d = (await import(pathToFileURL(doctor).href)) as { chromeCandidates(e: object, p: string): string[] };
    for (const platform of ['win32', 'linux', 'darwin'] as const) expect(d.chromeCandidates(winEnv, platform)).toEqual(chromeCandidates(winEnv, platform));
  });
});

describe('web profile browsers', () => {
  it('runs the Pixel profile on installed Chrome, and on Playwright Chromium without it', () => {
    expect(resolveWebBrowser('web:pixel-chrome', '/opt/google/chrome/chrome')).toEqual({ browser: 'chrome', chromePath: '/opt/google/chrome/chrome', fellBack: false });
    expect(resolveWebBrowser('web:pixel-chrome', null)).toEqual({ browser: 'chromium', fellBack: true });
    // Desktop Chrome has no fallback; iPhone is always WebKit.
    expect(resolveWebBrowser('web:desktop-chrome', null)).toEqual({ browser: 'chrome', fellBack: false });
    expect(resolveWebBrowser('web:iphone-webkit', null).browser).toBe('webkit');
    const flags = playwrightFlags({ platform: 'web:pixel-chrome', outputDir: 'o' }, 'chrome');
    expect(flags.slice(flags.indexOf('--browser'), flags.indexOf('--browser') + 2)).toEqual(['--browser', 'chrome']);
    expect(flags.slice(flags.indexOf('--device'))).toEqual(['--device', 'Pixel 7']);
  });

  it('downloads Chromium for the Pixel profile only when Chrome is missing, and says so', async () => {
    const asked: string[] = [];
    const logs: string[] = [];
    const ensureBrowserFn = async (b: string) => {
      asked.push(b);
      throw new Error('stop before starting a real driver');
    };
    const factory = createPlaywrightFactory({ chromePath: null, ensureBrowserFn: ensureBrowserFn as never, log: (m) => logs.push(m) });
    await expect(factory({ leaseId: 'ls_1', runId: 'r', platform: 'web:pixel-chrome', outputDir: 'o' } as never)).rejects.toThrow(/chromium is not installed and could not be downloaded/);
    expect(asked).toEqual(['chromium']);
    expect(logs.some((l) => l.includes('prefers Google Chrome, which is not installed; using Playwright chromium'))).toBe(true);
  });
});
