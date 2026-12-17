import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import type { operations } from '../src/lib/nijomart/schema';

type ResponseBody<K extends keyof operations> = operations[K] extends {
  responses: { 200: { content: { 'application/json': infer R } } };
}
  ? R
  : never;
export type Availability = ResponseBody<'getDriverAvailability'>;
export type Fix = operations['putDriverAvailability']['requestBody']['content']['application/json'];
export type Session = { token: string; user: { fullName: string | null } };
const origin = process.env.EXPO_PUBLIC_API_URL ?? 'http://127.0.0.1:4000';

export class ExpiredSession extends Error {}
async function request<T>(path: string, method: string, token?: string, body?: object): Promise<T> {
  if (
    !/^https:\/\/[^/]+$/.test(origin) &&
    !(__DEV__ && /^http:\/\/(127\.0\.0\.1|localhost|10\.0\.2\.2):\d+$/.test(origin))
  )
    throw Error('Use HTTPS or your local development server.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(origin + path, {
      method,
      signal: controller.signal,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && token)
      throw new ExpiredSession('Session expired. Sign out and sign in again.');
    if (res.status === 401) throw Error('Check your mobile number and password.');
    if (res.status === 429) throw Error('Too many attempts. Please wait before trying again.');
    const data = await res.json();
    if (!res.ok) throw Error(data.error || 'Unable to update your status.');
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

export async function login(phone: string, password: string) {
  let deviceId = await SecureStore.getItemAsync('nm.driver.device');
  if (!deviceId) {
    deviceId = Crypto.randomUUID();
    await SecureStore.setItemAsync('nm.driver.device', deviceId);
  }
  return request<Session>('/driver/login', 'POST', undefined, { phone, password, deviceId });
}
const path = '/driver/availability';
export const status = (token: string) => request<Availability>(path, 'GET', token);
export const publish = (token: string, fix: Fix) =>
  request<ResponseBody<'putDriverAvailability'>>(path, 'PUT', token, fix);
export const offline = (token: string) => request(path, 'DELETE', token);
export const logout = (token: string) => request('/auth/logout', 'POST', token);
