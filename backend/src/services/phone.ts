import { HttpError } from '../errors.js';

/**
 * Normalize an Indian mobile phone number to canonical E.164 format (`+91XXXXXXXXXX`).
 * Accepts:
 *   - 10 digits starting with 6-9 -> `+91` + digits
 *   - `91` + 10 digits starting with 6-9 -> `+91` + 10 digits
 *   - `+91` + 10 digits starting with 6-9 -> `+91` + 10 digits
 * Strips spaces, dashes, and brackets before validating.
 * Throws a 400 HttpError for any other input.
 */
export function normalizePhone(input: string): string {
  const cleaned = input.replace(/[\s\-()[\]]/g, '');

  if (/^[6-9][0-9]{9}$/.test(cleaned)) {
    return `+91${cleaned}`;
  }

  const withoutPlusMatch = /^91([6-9][0-9]{9})$/.exec(cleaned);
  if (withoutPlusMatch) {
    return `+91${withoutPlusMatch[1]}`;
  }

  const withPlusMatch = /^\+91([6-9][0-9]{9})$/.exec(cleaned);
  if (withPlusMatch) {
    return `+91${withPlusMatch[1]}`;
  }

  throw new HttpError(400, 'Invalid phone number');
}
