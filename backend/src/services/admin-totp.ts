import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newSeed() {
  return randomBytes(20);
}
export function base32(seed: Buffer) {
  let bits = 0,
    value = 0,
    result = '';
  for (const b of seed) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}

// Bind each encrypted seed to its account so swapping database rows fails.
export function seal(key: Buffer, user: string, seed: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(user));
  const body = Buffer.concat([cipher.update(seed), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}
export function unseal(key: Buffer, user: string, encrypted: string) {
  const data = Buffer.from(encrypted, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  cipher.setAAD(Buffer.from(user));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
}

// RFC 6238, SHA-1, six digits and a 30-second step.
export function codeAt(seed: Buffer, counter: number) {
  const moving = Buffer.alloc(8);
  moving.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', seed).update(moving).digest();
  const offset = digest[digest.length - 1]! & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}
export function consume(seed: Buffer, code: string, ms: number, last: number) {
  const step = Math.floor(ms / 30000);
  for (const n of [step, step - 1, step + 1]) {
    if (n > last && n >= 0 && timingSafeEqual(Buffer.from(codeAt(seed, n)), Buffer.from(code)))
      return n;
  }
  return null;
}
