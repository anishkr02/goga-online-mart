import { describe, expect, it, vi } from 'vitest';
import { GoogleRoutesProvider } from '../src/pricing/google-routes.js';
import { StraightLineProvider } from '../src/pricing/distance.js';
import { loadEnv } from '../src/config/env.js';

const shop = { lat: 27.51, lng: 94.5 };
const customer = { lat: 27.5, lng: 94.51 };
const warn = vi.fn();
function provider(request: typeof fetch, timeout = 3000) {
  return new GoogleRoutesProvider('mock-only', {
    getOptionalPositiveIntSetting: async (_, defaultMs) => {
      expect(defaultMs).toBe(3000);
      return timeout;
    },
    getSetting: async (key, schema) => {
      expect(key).toBe('batch.straight_line_factor');
      return schema.parse(1.7);
    },
  }, warn, request);
}
const estimate = () => new StraightLineProvider(1.7).distance(shop, customer);

describe('Google Routes checkout', () => {
  it('keeps local mode when the optional key is blank', () => {
    const env = loadEnv({ NODE_ENV:'test', DATABASE_URL: 'test', OTP_PEPPER: 'a'.repeat(16),
      AUTH_TOKEN_PEPPER: 'b'.repeat(16), GOOGLE_ROUTES_API_KEY: '   ' });
    expect(env.GOOGLE_ROUTES_API_KEY).toBeFalsy();
  });

  it('requests only driving metres from shop to customer without live traffic', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ routes: [{ distanceMeters: 4021 }] }));
    expect(await provider(request).distance(shop, customer)).toEqual({ meters: 4021, source: 'maps' });
    expect(request).toHaveBeenCalledTimes(1);
    const [url, options] = request.mock.calls[0]!;
    expect(url).toBe('https://routes.googleapis.com/directions/v2:computeRoutes');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: {
      'X-Goog-Api-Key': 'mock-only', 'X-Goog-FieldMask': 'routes.distanceMeters',
    } });
    expect(JSON.parse(String(options?.body))).toEqual({
      origin: { location: { latLng: { latitude: shop.lat, longitude: shop.lng } } },
      destination: { location: { latLng: { latitude: customer.lat, longitude: customer.lng } } },
      travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', computeAlternativeRoutes: false,
    });
  });

  it.each([{}, { routes: [] }])('refuses an unreachable destination %j', async body => {
    await expect(provider(async () => Response.json(body)).distance(shop, customer))
      .rejects.toMatchObject({ statusCode: 422 });
  });

  it.each([408, 429, 503])('uses the configured factor for HTTP %i', async status => {
    expect(await provider(async () => new Response(null, { status })).distance(shop, customer))
      .toEqual(await estimate());
  });

  it('does not disclose denied key details', async () => {
    await expect(provider(async () => new Response('private details', { status: 403 }))
      .distance(shop, customer)).rejects.toMatchObject({ statusCode: 503, message: 'Unable to check delivery distance' });
    expect(warn).toHaveBeenLastCalledWith('http_403');
  });

  it('aborts a stalled request and estimates', async () => {
    const slow: typeof fetch = (_, init) => new Promise((_, reject) =>
      init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    expect(await provider(slow, 10).distance(shop, customer)).toEqual(await estimate());
    expect(warn).toHaveBeenLastCalledWith('timeout');
  });

  it('estimates on a network failure without logging the thrown details', async () => {
    expect(await provider(async () => { throw new Error('private'); }).distance(shop, customer))
      .toEqual(await estimate());
    expect(warn).toHaveBeenLastCalledWith('network');
  });

  it.each([-1, 1.5, '500', null])('never bills malformed metres %j', async distanceMeters => {
    const service = provider(async () => Response.json({ routes: [{ distanceMeters }] }));
    expect(await service.distance(shop, customer)).toEqual(await estimate());
  });
});
