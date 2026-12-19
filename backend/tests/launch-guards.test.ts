import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';

const base = { DATABASE_URL: 'test', OTP_PEPPER: 'a'.repeat(20), AUTH_TOKEN_PEPPER: 'b'.repeat(20) };

describe('launch guards', () => {
  it('refuses to start production with mock SMS and email', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/real SMS and email provider/);
  });
  it('allows production mock messaging only with the explicit staging override', () => {
    expect(loadEnv({ ...base, NODE_ENV: 'production', ALLOW_MOCK_MESSAGING: 'true' }).ALLOW_MOCK_MESSAGING).toBe(true);
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', ALLOW_MOCK_MESSAGING: 'false' })).toThrow();
  });
  it('keeps development and test unaffected and requires NODE_ENV', () => {
    expect(loadEnv({ ...base, NODE_ENV: 'development' }).NODE_ENV).toBe('development');
    expect(loadEnv({ ...base, NODE_ENV: 'test' }).NODE_ENV).toBe('test');
    expect(() => loadEnv({ ...base })).toThrow(/NODE_ENV/);
  });
});
