import crypto from 'node:crypto';
import argon2 from 'argon2';
import { HttpError } from '../errors.js';
import { hmacSha256Hex } from './crypto.js';

let dummyPasswordHash: Promise<string> | undefined;

export async function hashCredential(value: string): Promise<string> {
  return argon2.hash(value, { type: argon2.argon2id });
}

export async function verifyCredential(hash: string, value: string): Promise<boolean> {
  return argon2.verify(hash, value);
}

export async function verifyDummyCredential(value: string): Promise<void> {
  dummyPasswordHash ??= argon2.hash(
    crypto.randomBytes(32).toString('base64url'),
    { type: argon2.argon2id },
  );
  await argon2.verify(await dummyPasswordHash, value);
}

export function generateEmailToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashEmailToken(pepper: string, token: string): string {
  return hmacSha256Hex(pepper, `email_token:${token}`);
}

export function validatePassword(password: string, phone: string, minimum: number): void {
  const phoneDigits = phone.replace(/\D/g, '');
  const nationalDigits = phoneDigits.startsWith('91') ? phoneDigits.slice(2) : phoneDigits;
  const hasUpper = /\p{Lu}/u.test(password);
  const hasLower = /\p{Ll}/u.test(password);
  const hasDigit = /\p{N}/u.test(password);
  const hasSpecial = /[^\p{L}\p{N}\s\p{C}]/u.test(password);
  const containsPhone = [phoneDigits, nationalDigits].some(
    (digits) => digits.length > 0 && password.includes(digits),
  );

  if (
    password.length < minimum ||
    password.length > 128 ||
    !hasUpper ||
    !hasLower ||
    !hasDigit ||
    !hasSpecial ||
    containsPhone
  ) {
    throw new HttpError(
      400,
      `Password must be ${minimum}-128 characters, include an uppercase letter, a lowercase letter, a digit, and a printable special character, and must not contain your phone number.`,
    );
  }
}

export function validatePin(pin: string, minimum: number, maximum: number): void {
  if (!/^[0-9]+$/.test(pin) || pin.length < minimum || pin.length > maximum) {
    throw new HttpError(400, `PIN must contain ${minimum}-${maximum} digits.`);
  }

  if (/^(\d)\1+$/.test(pin)) {
    throw new HttpError(400, 'PIN cannot use repeated or sequential digits.');
  }

  const digits = [...pin].map(Number);
  const ascending = digits.every((digit, index) => index === 0 || digit === digits[index - 1]! + 1);
  const descending = digits.every((digit, index) => index === 0 || digit === digits[index - 1]! - 1);
  if (ascending || descending) {
    throw new HttpError(400, 'PIN cannot use repeated or sequential digits.');
  }
}
