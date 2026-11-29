// Normalizes observed values so that the same thing reads the same on every platform.
// Parity diffing compares normalized values; raw values are kept for the report.
import type { ObservationType } from './spec/types.js';

const CURRENCY_SYMBOLS: Record<string, string> = {
  '$': 'USD', 'US$': 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₺': 'TRY', 'TL': 'TRY', '₹': 'INR', '₩': 'KRW', 'R$': 'BRL', 'C$': 'CAD', 'A$': 'AUD', 'CHF': 'CHF',
};
const ISO_CURRENCY = /\b([A-Z]{3})\b/;
const PERIODS: [RegExp, string][] = [
  [/\b(per |\/ ?|a )?(month|mo|monthly|ay|aylık)\b/i, 'month'],
  [/\b(per |\/ ?|a )?(year|yr|yearly|annual|annually|yıl|yıllık)\b/i, 'year'],
  [/\b(per |\/ ?|a )?(week|wk|weekly|hafta|haftalık)\b/i, 'week'],
];

export const collapseWhitespace = (s: string): string => s.replace(/[\s  ]+/g, ' ').trim();

/** Parses "1.234,56", "1,234.56", "4.99", "4,99" into a number. */
export function parseLocaleNumber(raw: string): number | undefined {
  const m = raw.match(/-?\d[\d.,\s  ']*/);
  if (!m) return undefined;
  let s = m[0].replace(/[\s  ']/g, '');
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot !== -1 && lastComma !== -1) {
    // The later separator is the decimal one.
    s = lastDot > lastComma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
  } else if (lastComma !== -1) {
    // "4,99" decimal vs "1,234" thousands: decimal when not exactly 3 trailing digits.
    const decimals = s.length - lastComma - 1;
    s = decimals === 3 && s.indexOf(',') === lastComma ? s.replace(',', '') : s.replace(/,/g, '.');
  } else if (lastDot !== -1) {
    const decimals = s.length - lastDot - 1;
    if (decimals === 3 && s.indexOf('.') !== lastDot) s = s.replace(/\./g, '');
  }
  s = s.replace(/[.,]$/, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

export interface PriceValue {
  currency: string | null;
  amount: number;
  period: string | null;
}

export function parsePrice(raw: string): PriceValue | undefined {
  const text = collapseWhitespace(raw);
  const amount = parseLocaleNumber(text);
  if (amount === undefined) return undefined;
  let currency: string | null = null;
  const symbols = Object.keys(CURRENCY_SYMBOLS).sort((a, b) => b.length - a.length);
  for (const sym of symbols) {
    if (text.includes(sym)) {
      currency = CURRENCY_SYMBOLS[sym]!;
      break;
    }
  }
  currency ??= text.match(ISO_CURRENCY)?.[1] ?? null;
  const period = PERIODS.find(([re]) => re.test(text))?.[1] ?? null;
  return { currency, amount, period };
}

const TRUTHY = new Set(['true', 'yes', 'present', 'visible', '1', 'shown', 'exists']);
const FALSY = new Set(['false', 'no', 'absent', 'hidden', '0', 'missing', 'none', '']);

const VISIBILITY: Record<string, string> = {
  visible: 'visible', shown: 'visible', true: 'visible', present: 'visible',
  clipped: 'clipped', partial: 'clipped', partially_visible: 'clipped', offscreen: 'clipped', 'off-screen': 'clipped', overflow: 'clipped',
  hidden: 'hidden', invisible: 'hidden', false: 'hidden',
  absent: 'absent', missing: 'absent', none: 'absent', '': 'absent',
};

/** Returns the normalized string stored in observations.normalized_value. */
export function normalizeObservation(type: ObservationType, raw: string | null): string | null {
  if (raw === null) return type === 'presence' || type === 'visibility' ? 'absent' : null;
  if (type === 'visibility') {
    const v = collapseWhitespace(raw).toLowerCase().replace(/\s+/g, '_');
    return VISIBILITY[v] ?? v;
  }
  switch (type) {
    case 'text':
      return collapseWhitespace(raw);
    case 'presence': {
      const v = collapseWhitespace(raw).toLowerCase();
      if (TRUTHY.has(v)) return 'present';
      if (FALSY.has(v)) return 'absent';
      return 'present';
    }
    case 'number':
    case 'count': {
      const n = parseLocaleNumber(raw);
      if (n === undefined) return collapseWhitespace(raw);
      return String(type === 'count' ? Math.trunc(n) : n);
    }
    case 'price': {
      const p = parsePrice(raw);
      if (!p) return collapseWhitespace(raw);
      return [p.currency ?? '?', p.amount.toFixed(2), p.period ? `/${p.period}` : ''].join(' ').trim();
    }
    case 'date': {
      const t = Date.parse(raw);
      return Number.isNaN(t) ? collapseWhitespace(raw) : new Date(t).toISOString().slice(0, 10);
    }
  }
}
