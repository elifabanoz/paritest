// Web profiles (v0.1 parity runs across these). `web` alone means desktop Chrome.
export interface WebProfile {
  label: string;
  /** Playwright MCP --browser value. */
  browser: 'chrome' | 'chromium' | 'webkit' | 'firefox' | 'msedge';
  /** Playwright MCP --device value (a Playwright device descriptor name). */
  device?: string;
  viewport?: string;
}

export const WEB_PROFILES: Record<string, WebProfile> = {
  'web:desktop-chrome': { label: 'Desktop Chrome', browser: 'chrome', viewport: '1280x800' },
  'web:iphone-webkit': { label: 'iPhone 15 (WebKit emulation)', browser: 'webkit', device: 'iPhone 15' },
  'web:pixel-chrome': { label: 'Pixel 7 (Chromium emulation)', browser: 'chromium', device: 'Pixel 7' },
};

export function webProfile(platform: string): WebProfile {
  return WEB_PROFILES[platform === 'web' ? 'web:desktop-chrome' : platform] ?? WEB_PROFILES['web:desktop-chrome']!;
}
