import type { GeoPoint } from './distance.js';
import { z } from 'zod';

const geoJsonPolygonSchema = z
  .object({
    type: z.literal('Polygon'),
    coordinates: z
      .array(
        z.array(
          z.tuple([z.number().finite(), z.number().finite()]),
        ).min(4),
      )
      .min(1),
  })
  .strict();

export type GeoJsonPolygon = z.infer<typeof geoJsonPolygonSchema>;

export function parseGeoJsonPolygon(value: unknown): GeoJsonPolygon {
  return geoJsonPolygonSchema.parse(value);
}

function pointOnSegment(point: GeoPoint, a: number[], b: number[]): boolean {
  const cross =
    (point.lng - a[0]!) * (b[1]! - a[1]!) -
    (point.lat - a[1]!) * (b[0]! - a[0]!);
  if (Math.abs(cross) > Number.EPSILON * 16) {
    return false;
  }
  return (
    point.lng >= Math.min(a[0]!, b[0]!) &&
    point.lng <= Math.max(a[0]!, b[0]!) &&
    point.lat >= Math.min(a[1]!, b[1]!) &&
    point.lat <= Math.max(a[1]!, b[1]!)
  );
}

function inRing(point: GeoPoint, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[j]!;
    const b = ring[i]!;
    if (pointOnSegment(point, a, b)) {
      return true;
    }
    const crosses =
      (a[1]! > point.lat) !== (b[1]! > point.lat) &&
      point.lng <
        ((b[0]! - a[0]!) * (point.lat - a[1]!)) /
          (b[1]! - a[1]!) +
          a[0]!;
    if (crosses) {
      inside = !inside;
    }
  }
  return inside;
}

export function pointInPolygon(point: GeoPoint, polygon: GeoJsonPolygon): boolean {
  const [outer, ...holes] = polygon.coordinates;
  if (!outer || !inRing(point, outer)) {
    return false;
  }
  return !holes.some((hole) => inRing(point, hole));
}
