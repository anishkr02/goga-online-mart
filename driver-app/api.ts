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

export type Work = ResponseBody<'getDriverWork'>;
export const work = (token: string) => request<Work>('/driver/work', 'GET', token);
export const offer = (token: string, id: string, action: 'accept' | 'reject') =>
  request('/driver/offers/' + id + '/' + action, 'POST', token);
export const pickup = (token: string, id: string) =>
  request('/driver/stops/' + id + '/pickup', 'POST', token);
export const release = (token: string, id: string) =>
  request('/driver/trips/' + id + '/release', 'POST', token);
export const deliver = (token: string, id: string, code: string) =>
  request('/driver/trips/' + id + '/deliver', 'POST', token, { code });

export const dashboard=(token:string)=>request<ResponseBody<'getDriverDashboard'>>('/driver/dashboard','GET',token);
export const history=(token:string,offset:number)=>request<ResponseBody<'getDriverHistory'>>('/driver/history?limit=10&offset='+offset,'GET',token);
export const tickets=(token:string)=>request<ResponseBody<'getDriverSupport'>>('/driver/support','GET',token);
export const support=(token:string,message:string)=>request('/driver/support','POST',token,{topic:'other',message});
export const explainPenalty=(token:string,id:string,explanation:string)=>request('/driver/penalties/'+id+'/explain','POST',token,{explanation});
export const tripAction=(token:string,id:string,action:'check-in'|'arrive'|'unavailable')=>request('/driver/trips/'+id+'/'+action,'POST',token);
export const verification=(token:string)=>request<ResponseBody<'getDriverVerification'>>('/driver/verification','GET',token);
