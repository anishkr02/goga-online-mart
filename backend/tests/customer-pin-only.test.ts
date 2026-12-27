import { afterEach, beforeEach, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const phone = '+919855500001';
let db: ScratchDatabase, app: FastifyInstance, now: number, ip = 1;
beforeEach(async () => {
  db = await createScratchDatabase(true); now = Date.parse('2026-12-27T10:00:00Z');
  app = db.registerApp(await buildApp({ pool: db.pool, authTokenPepper: 'fixture-auth-pepper-0123456789',
    otpPepper: 'fixture-otp-pepper-0123456789', corsOrigin: 'http://localhost:3000', logLevel: 'silent',
    nowFn: () => now, customerPinOnly: true }));
});
afterEach(async () => { await db?.cleanup(); });
const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload, remoteAddress: `10.50.0.${ip++ & 255}` });
const register = (pin: string) => post('/auth/customer/pin/register', { phone, confirmPhone: phone, fullName: 'Synthetic', pin, deviceId: 'first-phone' });
const login = (pin: string, deviceId = 'new-phone') => post('/auth/customer/pin/login', { phone, pin, deviceId });

it('signs up and signs in on a new device with number and PIN', async () => {
  expect((await register('1234')).statusCode).toBe(400);
  const made = await register('4286');
  expect(made.statusCode, made.body).toBe(201);
  expect((await login('4286')).statusCode).toBe(200);
  expect((await post('/auth/customer/login', { phone, password: '4286', deviceId: 'x-device' })).statusCode).toBe(401);
});

it('locks after five wrong PINs and for a day from ten', async () => {
  await register('4286');
  for (let i = 0; i < 5; i++) expect((await login('5793')).statusCode).toBe(401);
  expect((await login('4286')).statusCode).toBe(429);
  now += 15 * 60_000;
  for (let i = 0; i < 5; i++) expect((await login('5793')).statusCode).toBe(401);
  now += 23 * 3_600_000;
  expect((await login('4286')).statusCode).toBe(429);
  now += 3_600_000;
  expect((await login('4286')).statusCode).toBe(200);
});
