// Offline only. Use the same point-in-polygon rules as the checkout API.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { parseGeoJsonPolygon, pointInPolygon } from "../src/pricing/zones.js";
const file = process.argv[2];
assert(file, "Pass a JSON file containing polygon and samples");
const input = JSON.parse(readFileSync(file, "utf8"));
const polygon = parseGeoJsonPolygon(input.polygon);
const valid = (lng, lat) =>
  Number.isFinite(lng) &&
  Number.isFinite(lat) &&
  Math.abs(lng) <= 180 &&
  Math.abs(lat) <= 90;
for (const ring of polygon.coordinates) {
  assert.deepEqual(ring[0], ring.at(-1), "Close each ring");
  assert.equal(
    new Set(ring.slice(1).map((pair) => pair.join(","))).size,
    ring.length - 1,
    "Repeated vertex",
  );
  let area = 0;
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i],
      [a, b] = ring[i - 1];
    assert(valid(x, y), "Expected longitude then latitude");
    area += a * y - b * x;
  }
  assert(Math.abs(area) > 1e-12, "Degenerate ring");
}
assert(
  Array.isArray(input.samples) &&
    [true, false].every((v) => input.samples.some((s) => s.inside === v)),
  "Include inside and outside examples",
);
for (const [i, sample] of input.samples.entries()) {
  assert(valid(sample.lng, sample.lat), "Invalid sample " + i);
  assert.equal(
    pointInPolygon(sample, polygon),
    sample.inside,
    "Unexpected delivery result at sample " + i,
  );
}
console.log(
  "Passed",
  input.samples.length,
  "zone samples. No database changes.",
);
