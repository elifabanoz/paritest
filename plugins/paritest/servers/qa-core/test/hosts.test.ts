import { describe, expect, it } from 'vitest';
import { checkUrl, DEFAULT_ALLOWED_HOSTS, findUrls, hostAllowed, parseAllowedHosts } from '../src/driver/hosts.js';

describe('parseAllowedHosts', () => {
  it('accepts JSON arrays, comma and whitespace separated lists', () => {
    expect(parseAllowedHosts('["localhost","staging.example.com"]')).toEqual(['localhost', 'staging.example.com']);
    expect(parseAllowedHosts('localhost, 127.0.0.1 ,Staging.Example.com')).toEqual(['localhost', '127.0.0.1', 'staging.example.com']);
    expect(parseAllowedHosts('localhost\n127.0.0.1')).toEqual(['localhost', '127.0.0.1']);
  });

  it('falls back to the defaults when unset or unexpanded', () => {
    expect(parseAllowedHosts(undefined)).toEqual([...DEFAULT_ALLOWED_HOSTS]);
    expect(parseAllowedHosts('${user_config.allowed_hosts}')).toEqual([...DEFAULT_ALLOWED_HOSTS]);
    expect(parseAllowedHosts('  ')).toEqual([...DEFAULT_ALLOWED_HOSTS]);
  });
});

describe('hostAllowed / checkUrl', () => {
  const allowed = ['localhost', '127.0.0.1', '*.staging.example.com'];

  it('matches exact hosts and wildcard subdomains only', () => {
    expect(hostAllowed('localhost', allowed)).toBe(true);
    expect(hostAllowed('app.staging.example.com', allowed)).toBe(true);
    expect(hostAllowed('staging.example.com', allowed)).toBe(true);
    expect(hostAllowed('evilstaging.example.com', allowed)).toBe(false);
    expect(hostAllowed('localhost.evil.com', allowed)).toBe(false);
  });

  it('checks URLs, ports and schemes', () => {
    expect(checkUrl('http://localhost:8081/login', allowed)).toEqual({ ok: true });
    expect(checkUrl('localhost:8081', allowed)).toEqual({ ok: true });
    expect(checkUrl('about:blank', allowed)).toEqual({ ok: true });
    expect(checkUrl('https://example.com', allowed)).toMatchObject({ ok: false, reason: expect.stringContaining('"example.com" is not in allowedHosts') });
    expect(checkUrl('file:///C:/Windows/win.ini', allowed)).toMatchObject({ ok: false, reason: 'scheme file: is not allowed' });
    expect(checkUrl('javascript:alert(1)', allowed).ok).toBe(false);
    expect(checkUrl('http://user@evil.com@localhost/', allowed).ok).toBe(true);
    expect(checkUrl('http://localhost@evil.com/', allowed).ok).toBe(false);
  });
});

describe('findUrls', () => {
  it('finds url-like arguments, also nested', () => {
    expect(findUrls({ url: 'http://a' })).toEqual(['http://a']);
    expect(findUrls({ action: 'new', tab: { href: 'http://b' }, text: 'http://not-a-url-key' })).toEqual(['http://b']);
    expect(findUrls('nope')).toEqual([]);
  });
});
