import { describe, expect, it } from 'vitest';
import { normalizeObservation, parseLocaleNumber, parsePrice } from '../src/normalize.js';

describe('parseLocaleNumber', () => {
  it.each([
    ['4.99', 4.99],
    ['4,99', 4.99],
    ['1,234.56', 1234.56],
    ['1.234,56', 1234.56],
    ['1,234', 1234],
    ['1.234.567', 1234567],
    ['12 345,50', 12345.5],
    ['-3', -3],
  ])('%s -> %d', (raw, n) => expect(parseLocaleNumber(raw)).toBe(n));

  it('returns undefined without digits', () => expect(parseLocaleNumber('free')).toBeUndefined());
});

describe('parsePrice', () => {
  it('reads currency, amount and period', () => {
    expect(parsePrice('$4.99 / month')).toEqual({ currency: 'USD', amount: 4.99, period: 'month' });
    expect(parsePrice('39,99 € pro Jahr per year')).toEqual({ currency: 'EUR', amount: 39.99, period: 'year' });
    expect(parsePrice('₺149,99/ay')).toEqual({ currency: 'TRY', amount: 149.99, period: 'month' });
    expect(parsePrice('USD 4.99')).toEqual({ currency: 'USD', amount: 4.99, period: null });
  });
});

describe('normalizeObservation', () => {
  it('normalizes prices so equal prices compare equal across formats', () => {
    expect(normalizeObservation('price', '$4.99 / month')).toBe('USD 4.99 /month');
    expect(normalizeObservation('price', 'US$ 4,99 per month')).toBe('USD 4.99 /month');
  });

  it('collapses whitespace in text, including non-breaking spaces', () => {
    expect(normalizeObservation('text', '  7-day free \n trial ')).toBe('7-day free trial');
  });

  it('maps presence values and null to present/absent', () => {
    expect(normalizeObservation('presence', 'true')).toBe('present');
    expect(normalizeObservation('presence', 'Visible')).toBe('present');
    expect(normalizeObservation('presence', 'false')).toBe('absent');
    expect(normalizeObservation('presence', null)).toBe('absent');
  });

  it('normalizes visibility to visible / clipped / hidden / absent', () => {
    expect(normalizeObservation('visibility', 'visible')).toBe('visible');
    expect(normalizeObservation('visibility', 'Clipped')).toBe('clipped');
    expect(normalizeObservation('visibility', 'partially visible')).toBe('clipped');
    expect(normalizeObservation('visibility', 'hidden')).toBe('hidden');
    expect(normalizeObservation('visibility', null)).toBe('absent');
  });

  it('normalizes numbers, counts and dates', () => {
    expect(normalizeObservation('number', '1.234,5')).toBe('1234.5');
    expect(normalizeObservation('count', '3 items')).toBe('3');
    expect(normalizeObservation('date', '2026-11-29T10:00:00Z')).toBe('2026-11-29');
    expect(normalizeObservation('text', null)).toBeNull();
  });
});
