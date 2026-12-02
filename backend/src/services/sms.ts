/**
 * Abstraction over SMS delivery providers so no provider key or SDK is coupled to auth logic.
 */
export interface SmsSender {
  sendOtp(phone: string, code: string): Promise<void>;
}

/**
 * Development/Stage-1 mock SMS sender. Logs a masked destination only.
 * Never ship real SMS keys or print OTP codes in production logs.
 */
export class ConsoleMockSmsSender implements SmsSender {
  constructor(private readonly logCodeInDev = false) {}

  async sendOtp(phone: string, code: string): Promise<void> {
    const masked = phone.length > 4 ? `***${phone.slice(-4)}` : '****';
    if (this.logCodeInDev && process.env.NODE_ENV === 'development') {
      console.info(`[MOCK SMS] OTP dispatched to ${masked}: ${code}`);
    } else {
      console.info(`[MOCK SMS] OTP dispatched to ${masked}`);
    }
  }
}
