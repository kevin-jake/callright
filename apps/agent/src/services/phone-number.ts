import { config } from '../config';

// One stored form for a number, or the same person becomes two contacts. The live line proved it:
// oFono reports the caller as +639760255475 while the dashboard had saved 09760255475, so caller
// history and lookup_contact each saw half the calls.

const TRUNK_PREFIX = '0';
// Shortest national number worth rewriting. Guards extensions and service codes ("100", "911"),
// which must stay exactly as dialled.
const MIN_NATIONAL_DIGITS = 9;

/**
 * E.164 where the number allows it, otherwise the digits as given -- never empty, never thrown:
 * a number this cannot parse must still match itself.
 */
export function canonicalizePhone(
  value: string,
  countryCode = config.phone?.countryCode ?? '',
): string {
  const cleaned = value.replace(/[^\d+]/g, '');
  if (!cleaned) {
    return '';
  }

  // A + means the caller already told us the country.
  if (cleaned.startsWith('+')) {
    return `+${cleaned.slice(1).replace(/\D/g, '')}`;
  }

  const digits = cleaned.replace(/\D/g, '');
  if (!countryCode) {
    return digits;
  }

  // 09171234567 -> +639171234567. The trunk prefix only means "national call" at home.
  if (digits.startsWith(TRUNK_PREFIX) && digits.length - 1 >= MIN_NATIONAL_DIGITS) {
    return `+${countryCode}${digits.slice(1)}`;
  }

  // 639171234567 -> +639171234567, but never 63 on its own or a short code that happens to start
  // with the same digits.
  if (digits.startsWith(countryCode) && digits.length - countryCode.length >= MIN_NATIONAL_DIGITS) {
    return `+${digits}`;
  }

  return digits;
}

/**
 * A caller id from a telephony provider. 'unknown' is a sentinel for a withheld number, not a
 * number, and an unparseable id keeps its original text so two calls from it still match.
 */
export function canonicalizeCallerPhone(value: string): string {
  if (!value || value === 'unknown') {
    return value;
  }
  return canonicalizePhone(value) || value;
}
