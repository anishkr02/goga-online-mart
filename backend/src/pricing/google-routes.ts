import { z } from 'zod';
import { HttpError } from '../errors.js';
import type { SettingsService } from '../services/settings.js';
import { StraightLineProvider, type DistanceProvider, type DistanceResult, type GeoPoint } from './distance.js';

const endpoint = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const responseSchema = z.object({
  routes: z.array(z.object({ distanceMeters: z.number().int().min(0).max(2147483647) })),
});
function waypoint(point: GeoPoint) {
  return { location: { latLng: { latitude: point.lat, longitude: point.lng } } };
}

export class GoogleRoutesProvider implements DistanceProvider {
  constructor(
    private readonly key: string,
    private readonly settings: Pick<SettingsService, 'getSetting' | 'getOptionalPositiveIntSetting'>,
    private readonly warn: (reason: string) => void,
    private readonly request: typeof fetch = fetch,
  ) {}

  async distance(from: GeoPoint, to: GeoPoint): Promise<DistanceResult> {
    const timeout = await this.settings.getOptionalPositiveIntSetting('maps.timeout_ms', 3000);
    const signal = AbortSignal.timeout(timeout);
    const estimate = async (reason: string) => {
      this.warn(reason);
      const factor = await this.settings.getSetting('batch.straight_line_factor', z.number().positive());
      return new StraightLineProvider(factor).distance(from, to);
    };

    let response: Response;
    try {
      response = await this.request(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.key,
          'X-Goog-FieldMask': 'routes.distanceMeters',
        },
        body: JSON.stringify({
          origin: waypoint(from),
          destination: waypoint(to),
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_UNAWARE',
          computeAlternativeRoutes: false,
        }),
      });
    } catch {
      return estimate(signal.aborted ? 'timeout' : 'network');
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const status = response.status;
      if (status === 408 || status === 429 || status >= 500) return estimate('http_' + status);
      // Do not silently hide a denied key or an invalid request.
      this.warn('http_' + status);
      throw new HttpError(503, 'Unable to check delivery distance');
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      return estimate(signal.aborted ? 'timeout' : 'invalid_json');
    }
    // With this field mask an empty repeated routes field can be omitted entirely.
    if (data && typeof data === 'object' && !Array.isArray(data) && !Object.keys(data).length) {
      throw new HttpError(422, 'Unable to quote this cart');
    }
    const parsed = responseSchema.safeParse(data);
    if (!parsed.success) return estimate('invalid_response');
    const route = parsed.data.routes[0];
    if (!route) throw new HttpError(422, 'Unable to quote this cart');
    return { meters: route.distanceMeters, source: 'maps' };
  }
}
