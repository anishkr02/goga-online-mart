import crypto from 'node:crypto';

/**
 * Compute an HMAC-SHA256 hex digest using a server-side pepper.
 */
export function hmacSha256Hex(pepper: string, value: string): string {
  return crypto.createHmac('sha256', pepper).update(value, 'utf8').digest('hex');
}

/**
 * Constant-time equality check between two hex digests.
 */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Generate a cryptographically random numeric OTP of `digits` length.
 */
export function generateNumericOtp(digits: number): string {
  if (!Number.isInteger(digits) || digits < 4 || digits > 10) {
    throw new Error(`Invalid OTP digit length: ${digits}`);
  }
  const max = 10 ** digits;
  return crypto.randomInt(0, max).toString().padStart(digits, '0');
}

/**
 * Generate a 256-bit opaque bearer token encoded as base64url.
 */
export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}
