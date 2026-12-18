import { HttpError } from '../errors.js';

export interface LoadProduct {
  id: string;
  packed_weight_g: number | null;
  delivery_class: 'standard' | 'weight_based' | 'special';
  default_weight_g: number | null;
  handling: string | null;
}

interface Vehicle {
  vehicle_type: string;
  max_load_g: number;
}

// Next fit in descending order. Keep identical units together where possible.
// Arithmetic over full trips avoids allocating an array per item or per trip.
function tripsFor(lines: { grams: number; qty: number }[], limit: number) {
  let trips = 1;
  let space = limit;
  for (const { grams, qty } of [...lines].sort((a,b) => b.grams - a.grams)) {
    const take = Math.min(qty, Math.floor(space / grams));
    space -= take * grams;
    const rest = qty - take;
    if (!rest) continue;
    const perTrip = Math.floor(limit / grams);
    if (!perTrip) return null;
    const extra = Math.ceil(rest / perTrip);
    trips += extra;
    space = limit - (rest - (extra - 1) * perTrip) * grams;
  }
  return trips;
}

export function planLoad(items: { product: LoadProduct; qty: number }[], fleet: Vehicle[]) {
  const lines = items.map(({ product: p, qty }) => {
    const special = p.delivery_class === 'special' || !!p.handling;
    const grams = p.packed_weight_g ?? (!special && p.delivery_class === 'standard' ? p.default_weight_g : null);
    if (!grams || (special && !p.handling)) {
      throw new HttpError(422, 'Seller must confirm packed weight and handling before checkout');
    }
    return { productId: p.id, qty, grams, estimated: p.packed_weight_g === null,
      deliveryClass: special ? 'special' : p.delivery_class, handling: p.handling };
  }).sort((a,b) => a.productId.localeCompare(b.productId) || a.qty - b.qty);
  const totalGrams = lines.reduce((sum, l) => sum + l.grams * l.qty, 0);
  if (!Number.isSafeInteger(totalGrams)) throw new HttpError(422, 'Load exceeds numeric range');
  const special = lines.some(l => l.handling);
  const vehicles = special ? [] : fleet.filter(v => v.max_load_g >= totalGrams)
    .map(v => v.vehicle_type).sort();
  const limit = Math.max(0, ...fleet.map(v => v.max_load_g));
  const trips = special || !limit ? null : tripsFor(lines, limit);
  return { totalGrams, lines, vehicles, trips, checkoutAllowed: trips === 1,
    status: trips === null ? 'manual_review' : trips > 1 ? 'multiple_trips' : 'single_trip' };
}
