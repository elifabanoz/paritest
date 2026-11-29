// allowedHosts guard. Agents may only navigate to these hosts; everything else is refused
// before the call reaches the driver.

export const DEFAULT_ALLOWED_HOSTS = ['localhost', '127.0.0.1', '[::1]'] as const;

/**
 * Parses PARITEST_ALLOWED_HOSTS. How Claude Code renders a `multiple` userConfig value into an
 * env var is not documented, so accept a JSON array as well as comma / whitespace separated text.
 */
export function parseAllowedHosts(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '' || /\$\{[^}]+\}/.test(raw)) return [...DEFAULT_ALLOWED_HOSTS];
  let items: unknown[];
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      items = Array.isArray(parsed) ? parsed : [trimmed];
    } catch {
      items = trimmed.slice(1, -1).split(/[\s,]+/);
    }
  } else {
    items = trimmed.split(/[\s,;]+/);
  }
  const hosts = items
    .filter((h): h is string => typeof h === 'string')
    .map((h) => h.trim().replace(/^["']|["']$/g, '').toLowerCase())
    .filter(Boolean);
  return hosts.length ? [...new Set(hosts)] : [...DEFAULT_ALLOWED_HOSTS];
}

/** `example.com` matches only itself; `*.example.com` matches subdomains and example.com itself. */
export function hostAllowed(hostname: string, allowed: readonly string[]): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return allowed.some((pattern) => {
    const p = pattern.replace(/:\d+$/, '');
    if (p.startsWith('*.')) {
      const base = p.slice(2);
      return h === base || h.endsWith(`.${base}`);
    }
    return h === p;
  });
}

export type UrlCheck = { ok: true } | { ok: false; reason: string };

const SAFE_SCHEMES = new Set(['about:', 'data:']);

export function checkUrl(url: string, allowed: readonly string[]): UrlCheck {
  let u: URL;
  // "localhost:8081/x" would otherwise parse as scheme "localhost:".
  if (/^[^/:?#\s]+:\d+(?:[/?#]|$)/.test(url)) url = `http://${url}`;
  try {
    u = new URL(url);
  } catch {
    // Playwright accepts "localhost:8081" without a scheme; treat it as http.
    try {
      u = new URL(`http://${url}`);
    } catch {
      return { ok: false, reason: `not a valid URL: ${url}` };
    }
  }
  if (SAFE_SCHEMES.has(u.protocol)) return { ok: true };
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, reason: `scheme ${u.protocol} is not allowed` };
  }
  return hostAllowed(u.hostname, allowed)
    ? { ok: true }
    : { ok: false, reason: `host "${u.hostname}" is not in allowedHosts [${allowed.join(', ')}]` };
}

const URL_KEYS = new Set(['url', 'href', 'uri']);

/** Finds URL-like string arguments anywhere in a tool call's arguments. */
export function findUrls(args: unknown, depth = 0): string[] {
  if (depth > 5 || args === null || typeof args !== 'object') return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (typeof v === 'string' && URL_KEYS.has(k.toLowerCase())) out.push(v);
    else if (v && typeof v === 'object') out.push(...findUrls(v, depth + 1));
  }
  return out;
}
