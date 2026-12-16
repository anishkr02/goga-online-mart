import type { AppEnv } from '../config/env.js';
import { CashfreeSandbox } from './cashfree.js';
import { MockGateway, type PaymentGateway } from './gateway.js';

export function configuredGateway(env: AppEnv): PaymentGateway | undefined {
  const provider = env.PAYMENT_PROVIDER;
  if (provider === 'off') return undefined;
  if (provider === 'cashfree_sandbox') {
    if (env.NODE_ENV === 'production') throw new Error('Sandbox payments disabled in production');
    if (!env.CASHFREE_CLIENT_ID || !env.CASHFREE_CLIENT_SECRET) {
      throw new Error('Both Cashfree sandbox credentials are required');
    }
    return new CashfreeSandbox(env.CASHFREE_CLIENT_ID, env.CASHFREE_CLIENT_SECRET);
  }
  if (env.NODE_ENV !== 'production' && env.PAYMENT_WEBHOOK_SECRET) {
    return new MockGateway(env.PAYMENT_WEBHOOK_SECRET);
  }
  if (provider === 'mock') throw new Error('Mock payments unavailable');
  return undefined;
}
