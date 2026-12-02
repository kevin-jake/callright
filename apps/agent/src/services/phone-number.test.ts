import { describe, expect, it } from 'vitest';
import { canonicalizePhone } from './phone-number';

describe('canonicalizePhone', () => {
  it('gives the two forms the live line produced the same key', () => {
    // The pair that became two contacts for one person.
    expect(canonicalizePhone('09760255475', '63')).toBe('+639760255475');
    expect(canonicalizePhone('+639760255475', '63')).toBe('+639760255475');
    expect(canonicalizePhone('0976 025 5475', '63')).toBe('+639760255475');
    expect(canonicalizePhone('+63 976-025-5475', '63')).toBe('+639760255475');
    expect(canonicalizePhone('639760255475', '63')).toBe('+639760255475');
  });

  it('leaves extensions and service codes exactly as dialled', () => {
    expect(canonicalizePhone('100', '63')).toBe('100');
    expect(canonicalizePhone('911', '63')).toBe('911');
    expect(canonicalizePhone('0123', '63')).toBe('0123');
    expect(canonicalizePhone('63', '63')).toBe('63');
  });

  it('keeps a foreign number on its own country code', () => {
    expect(canonicalizePhone('+15551234567', '63')).toBe('+15551234567');
  });

  it('passes digits through when no country code is configured', () => {
    expect(canonicalizePhone('09760255475', '')).toBe('09760255475');
    expect(canonicalizePhone('+639760255475', '')).toBe('+639760255475');
  });

  it('never throws or empties a value it cannot parse', () => {
    expect(canonicalizePhone('', '63')).toBe('');
    expect(canonicalizePhone('unknown', '63')).toBe('');
    expect(canonicalizePhone('++63--976', '63')).toBe('+63976');
  });
});
