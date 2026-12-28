import type { AppEnv } from '../config/env.js';
import { HttpError } from '../errors.js';
import { ConsoleMockSmsSender, DisabledSmsSender, type SmsSender } from './sms.js';
import { ConsoleMockEmailSender, type EmailPurpose, type EmailSender } from './email.js';
import { StagingInbox, StagingSmsSender, StagingEmailSender } from './staging-inbox.js';

type Fetcher = typeof fetch;

export class Msg91SmsSender implements SmsSender {
  constructor(
    private readonly authKey: string,
    private readonly templateId: string,
    private readonly otpVariable: string,
    private readonly fetcher: Fetcher = fetch,
  ) {}

  async sendOtp(phone: string, code: string): Promise<void> {
    try {
      if (!/^\+91[6-9]\d{9}$/.test(phone)) throw new Error();
      const response = await this.fetcher('https://control.msg91.com/api/v5/flow', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: { authkey: this.authKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          template_id: this.templateId,
          short_url: '0',
          recipients: [{ mobiles: phone.slice(1), [this.otpVariable]: code }],
        }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json() as { type?: string };
      if (result.type !== 'success') throw new Error();
    } catch {
      // Do not expose provider response bodies, request data, or credentials.
      throw new HttpError(503, 'SMS delivery unavailable');
    }
  }
}

export class BrevoEmailSender implements EmailSender {
  constructor(
    private readonly apiKey: string,
    private readonly senderEmail: string,
    private readonly senderName: string,
    private readonly fetcher: Fetcher = fetch,
  ) {}

  async sendEmail(to: string, purpose: EmailPurpose, link: string): Promise<void> {
    const subject = purpose === 'verify_email' ? 'Verify your NijoMart email' : 'Reset your NijoMart password';
    try {
      const response = await this.fetcher('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: { 'api-key': this.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          sender: { email: this.senderEmail, name: this.senderName },
          to: [{ email: to }],
          subject,
          textContent: [subject, purpose === 'verify_email' ? 'Confirm your email address using this private link:' : 'Choose a new password using this private link:', link, 'Do not forward this link. If you did not request this, ignore this email.'].join('\n\n'),
        }),
      });
      if (response.status !== 201) throw new Error();
      const result = await response.json() as { messageId?: string };
      if (typeof result.messageId !== 'string' || !result.messageId) throw new Error();
    } catch {
      throw new Error('Email provider unavailable');
    }
  }
}

export function configuredMessaging(env: AppEnv): { smsSender: SmsSender; emailSender: EmailSender } {
  if (env.NODE_ENV === 'production' && (env.LOCAL_STAGING_AUTH || env.ALLOW_MOCK_MESSAGING
    || !['msg91','off'].includes(env.SMS_PROVIDER) || env.EMAIL_PROVIDER !== 'brevo')) {
    throw new Error('Production requires real messaging providers without staging overrides');
  }
  if (env.LOCAL_STAGING_AUTH) {
    if (env.NODE_ENV !== 'staging') throw new Error('Local staging inbox is unavailable outside staging');
    const inbox = new StagingInbox();
    return { smsSender: new StagingSmsSender(inbox), emailSender: new StagingEmailSender(inbox) };
  }
  return {
    smsSender: env.SMS_PROVIDER === 'msg91'
      ? new Msg91SmsSender(env.MSG91_AUTH_KEY!, env.MSG91_TEMPLATE_ID!, env.MSG91_OTP_VARIABLE)
      : env.SMS_PROVIDER === 'off' ? new DisabledSmsSender() : new ConsoleMockSmsSender(true),
    emailSender: env.EMAIL_PROVIDER === 'brevo'
      ? new BrevoEmailSender(env.BREVO_API_KEY!, env.BREVO_SENDER_EMAIL!, env.BREVO_SENDER_NAME)
      : new ConsoleMockEmailSender(),
  };
}
