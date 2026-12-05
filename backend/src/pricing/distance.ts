export interface GeoPoint {
  lat: number;
  lng: number;
}

export type DistanceSource = 'maps' | 'fallback_straight_line_x1_3';

export interface DistanceResult {
  meters: number;
  source: DistanceSource;
}

export interface DistanceProvider {
  distance(from: GeoPoint, to: GeoPoint): Promise<DistanceResult>;
}

const EARTH_RADIUS_METERS = 6_371_000;

export class StraightLineProvider implements DistanceProvider {
  constructor(private readonly straightLineFactor: number) {
    if (!Number.isFinite(straightLineFactor) || straightLineFactor <= 0) {
      throw new RangeError('straightLineFactor must be positive');
    }
  }

  async distance(from: GeoPoint, to: GeoPoint): Promise<DistanceResult> {
    const lat1 = (from.lat * Math.PI) / 180;
    const lat2 = (to.lat * Math.PI) / 180;
    const deltaLat = lat2 - lat1;
    const deltaLng = ((to.lng - from.lng) * Math.PI) / 180;
    const haversine =
      Math.sin(deltaLat / 2) ** 2 +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2;
    const angle = 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
    const meters = Math.ceil(
      EARTH_RADIUS_METERS * angle * this.straightLineFactor,
    );
    if (!Number.isSafeInteger(meters) || meters < 0) {
      throw new RangeError('Computed distance is invalid');
    }
    return { meters, source: 'fallback_straight_line_x1_3' };
  }
}

export function distanceKey(from: GeoPoint, to: GeoPoint): string {
  return `${from.lat},${from.lng}:${to.lat},${to.lng}`;
}

export class FakeProvider implements DistanceProvider {
  constructor(
    private readonly distances: ReadonlyMap<string, DistanceResult>,
  ) {}

  async distance(from: GeoPoint, to: GeoPoint): Promise<DistanceResult> {
    const result = this.distances.get(distanceKey(from, to));
    if (!result) {
      throw new Error(`No fake distance configured for ${distanceKey(from, to)}`);
    }
    return result;
  }
}
