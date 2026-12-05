export type EmailPurpose = 'verify_email' | 'reset_password';

export interface EmailSender {
  sendEmail(to: string, purpose: EmailPurpose, link: string): Promise<void>;
}

export class ConsoleMockEmailSender implements EmailSender {
  async sendEmail(to: string, purpose: EmailPurpose, link: string): Promise<void> {
    const masked = to.replace(/^(.).+(@.+)$/, '$1***$2');
    if (process.env.NODE_ENV === 'development') {
      console.info(`[MOCK EMAIL] ${purpose} message queued for ${masked}: ${link}`);
    } else {
      console.info(`[MOCK EMAIL] ${purpose} message queued for ${masked}`);
    }
  }
}
