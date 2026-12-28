import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrevoEmailSender, Msg91SmsSender } from '../src/services/messaging-providers.js';
import { StagingEmailSender, StagingInbox, StagingSmsSender } from '../src/services/staging-inbox.js';

const phone = '+919000000101';
const email = 'driver1@nijomart.example.invalid';
const link = 'https://example.invalid/driver/email/verify?token=synthetic';
const response = (status: number, value: unknown) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json' },
});
describe('messaging provider adapters (no external calls)', () => {
  it('sends service-generated OTP via the approved MSG91 flow', async () => {
    const fake = vi.fn<typeof fetch>().mockResolvedValue(response(200, { type: 'success' }));
    await new Msg91SmsSender('test-key', 'template', 'VAR1', fake).sendOtp(phone, '123456');
    const [url, options] = fake.mock.calls[0]!;
    expect(url).toBe('https://control.msg91.com/api/v5/flow');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { authkey: 'test-key' } });
    expect(JSON.parse(options!.body as string)).toEqual({
      template_id: 'template', short_url: '0', recipients: [{ mobiles: '919000000101', VAR1: '123456' }],
    });
  });
  it.each([500, 429, 200])('sanitizes MSG91 failure %i', async status => {
    const fake = vi.fn<typeof fetch>().mockResolvedValue(response(status, { type: 'error', message: 'private token' }));
    await expect(new Msg91SmsSender('test-key', 'template', 'VAR1', fake).sendOtp(phone, '123456'))
      .rejects.toMatchObject({ statusCode: 503, message: 'SMS delivery unavailable' });
  });
  it('sanitizes transport failure and refuses non-Indian destinations', async () => {
    const fake = vi.fn<typeof fetch>().mockRejectedValue(new Error('private transport error'));
    const sender = new Msg91SmsSender('test-key', 'template', 'VAR1', fake);
    await expect(sender.sendOtp(phone, '123456')).rejects.toThrow('SMS delivery unavailable');
    await expect(sender.sendOtp('+10000000000', '123456')).rejects.toThrow('SMS delivery unavailable');
    expect(fake).toHaveBeenCalledTimes(1);
  });
  it.each(['verify_email', 'reset_password'] as const)('sends a Brevo %s message', async purpose => {
    const fake = vi.fn<typeof fetch>().mockResolvedValue(response(201, { messageId: 'synthetic' }));
    await new BrevoEmailSender('test-key', 'sender@example.invalid', 'NijoMart', fake).sendEmail(email, purpose, link);
    const [url, options] = fake.mock.calls[0]!;
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'api-key': 'test-key' } });
    expect(JSON.parse(options!.body as string)).toMatchObject({
      sender: { email: 'sender@example.invalid', name: 'NijoMart' }, to: [{ email }],
      subject: purpose === 'verify_email' ? 'Verify your NijoMart email' : 'Reset your NijoMart password',
      textContent: expect.stringContaining(link),
    });
    expect(JSON.parse(options!.body as string).textContent).toContain('Do not forward');
  });
  it('sanitizes Brevo errors and malformed success', async () => {
    const fake = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(400, { message: 'private info' }))
      .mockResolvedValueOnce(response(201, {}))
      .mockRejectedValueOnce(new Error('private transport error'));
    const sender = new BrevoEmailSender('test-key', 'sender@example.invalid', 'NijoMart', fake);
    for (let i = 0; i < 3; i++) await expect(sender.sendEmail(email, 'verify_email', link)).rejects.toThrow('Email provider unavailable');
  });
});
describe('synthetic staging inbox', () => {
  const dirs: string[] = [];
  afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
  async function make(now?: () => number) {
    const dir = await mkdtemp(join(tmpdir(), 'nijomart-inbox-'));
    dirs.push(dir);
    return new StagingInbox(dir, now);
  }
  it('restricts recipients and consumes the latest value once', async () => {
    const inbox = await make();
    const sms = new StagingSmsSender(inbox);
    const mail = new StagingEmailSender(inbox);
    await expect(sms.sendOtp('+919000000199', '123456')).rejects.toMatchObject({ statusCode: 403 });
    await expect(mail.sendEmail('other@example.invalid', 'verify_email', link)).rejects.toMatchObject({ statusCode: 403 });
    await sms.sendOtp(phone, '123456');
    await sms.sendOtp(phone, '456789');
    const results = await Promise.allSettled([inbox.take('otp', phone), inbox.take('otp', phone)]);
    expect(results.filter(r => r.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: '456789' }]);
    await mail.sendEmail(email, 'verify_email', link);
    await expect(inbox.take('verify_email', email)).resolves.toBe(link);
    await expect(inbox.take('verify_email', email)).rejects.toThrow();
  });
  it('cannot construct an inbox in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() => new StagingInbox()).toThrow(/unavailable in production/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('expires and removes stale values', async () => {
    let now = 0;
    const inbox = await make(() => now);
    await inbox.put('otp', phone, '123456');
    now = 5 * 60_000;
    await expect(inbox.take('otp', phone)).rejects.toThrow(/expired/);
    await expect(inbox.take('otp', phone)).rejects.toThrow();
  });
});
