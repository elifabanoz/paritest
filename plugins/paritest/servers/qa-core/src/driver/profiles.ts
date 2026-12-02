// Web profiles (v0.1 parity runs across these). `web` alone means desktop Chrome.
import { findChrome } from './chrome.js';

export type WebBrowser = 'chrome' | 'chromium' | 'webkit' | 'firefox' | 'msedge';

export interface WebProfile {
  label: string;
  /** Playwright MCP --browser value. */
  browser: WebBrowser;
  /**
   * Used when `browser` is `chrome` and Google Chrome is not installed. The profile then runs on
   * Playwright's Chromium (the same Blink engine), downloaded on first use without the headless shell.
   */
  fallback?: 'chromium';
  /** Playwright MCP --device value (a Playwright device descriptor name). */
  device?: string;
  viewport?: string;
}

export const WEB_PROFILES: Record<string, WebProfile> = {
  'web:desktop-chrome': { label: 'Desktop Chrome', browser: 'chrome', viewport: '1280x800' },
  'web:iphone-webkit': { label: 'iPhone 15 (WebKit emulation)', browser: 'webkit', device: 'iPhone 15' },
  // Installed Chrome first: nothing to download, so a first run starts sooner (M6 timing).
  'web:pixel-chrome': { label: 'Pixel 7 (Chrome emulation)', browser: 'chrome', fallback: 'chromium', device: 'Pixel 7' },
};

export function webProfile(platform: string): WebProfile {
  return WEB_PROFILES[platform === 'web' ? 'web:desktop-chrome' : platform] ?? WEB_PROFILES['web:desktop-chrome']!;
}

export interface ResolvedBrowser {
  browser: WebBrowser;
  /** Chrome's path when the profile runs on installed Chrome. */
  chromePath?: string;
  /** True when Chrome was missing and the profile's fallback is used. */
  fellBack: boolean;
}

/** The browser a profile actually runs on, on this machine. `chromePath: null` means Chrome is not installed. */
export function resolveWebBrowser(platform: string, chromePath: string | null = findChrome() ?? null): ResolvedBrowser {
  const p = webProfile(platform);
  if (p.browser !== 'chrome') return { browser: p.browser, fellBack: false };
  if (chromePath) return { browser: 'chrome', chromePath, fellBack: false };
  if (p.fallback) return { browser: p.fallback, fellBack: true };
  return { browser: 'chrome', fellBack: false };
}
