// Finds Google Chrome where Playwright looks for its "chrome" channel (playwright-core
// _createChromiumChannel), so "found" here means Playwright MCP's `--browser chrome` will start.
import { existsSync } from 'node:fs';
import path from 'node:path';

const SUFFIX: Partial<Record<NodeJS.Platform, string>> = {
  linux: '/opt/google/chrome/chrome',
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  win32: '\\Google\\Chrome\\Application\\chrome.exe',
};

/** Every path Playwright would try, in its order. */
export function chromeCandidates(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  const suffix = SUFFIX[platform];
  if (!suffix) return [];
  if (platform !== 'win32') return [suffix];
  const get = (name: string) => env[name] ?? env[name.toUpperCase()] ?? Object.entries(env).find(([k]) => k.toUpperCase() === name.toUpperCase())?.[1];
  const prefixes = [
    get('LOCALAPPDATA'),
    get('PROGRAMFILES'),
    get('PROGRAMFILES(X86)'),
    get('HOMEDRIVE') ? `${get('HOMEDRIVE')}\\Program Files` : undefined,
    get('HOMEDRIVE') ? `${get('HOMEDRIVE')}\\Program Files (x86)` : undefined,
  ].filter((p): p is string => !!p);
  return prefixes.map((p) => path.win32.join(p, suffix));
}

export function findChrome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): string | undefined {
  return chromeCandidates(env, platform).find((p) => exists(p));
}
