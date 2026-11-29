// Platforms are written as `platform` or `platform:profile` (web:iphone-webkit).
export const BASE_PLATFORMS = ['web', 'android', 'ios'] as const;
export type BasePlatform = (typeof BASE_PLATFORMS)[number];

export const PLATFORM_PATTERN = /^(web|android|ios)(:[a-z0-9]+(?:-[a-z0-9]+)*)?$/;

export function basePlatform(platform: string): string {
  const i = platform.indexOf(':');
  return i === -1 ? platform : platform.slice(0, i);
}

/**
 * True when `declared` (from a spec) covers `requested` (from a run or override):
 * an exact match, or a bare platform covering any of its profiles (web covers web:pixel-chrome).
 */
export function platformCovers(declared: string, requested: string): boolean {
  return declared === requested || (!declared.includes(':') && basePlatform(requested) === declared);
}

export function anyPlatformCovers(declared: readonly string[], requested: string): boolean {
  return declared.some((d) => platformCovers(d, requested));
}

/**
 * True when `key` (a platform override or expected-difference platform) applies to at least one
 * declared platform: web applies to web:iphone-webkit and web:iphone-webkit applies to web.
 */
export function platformApplies(declared: readonly string[], key: string): boolean {
  return declared.some((d) => platformCovers(d, key) || platformCovers(key, d));
}
