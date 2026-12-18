import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../errors.js';
import { commissionPaise } from '../pricing/fees.js';

function validateLoad(fields: ProductFields, deliveryClass: string) {
  if (!fields.isActive) return;
  if ((deliveryClass !== 'standard' || fields.handling) && !fields.packedWeightG)
    throw new HttpError(400, 'Packed weight in grams is required before publishing');
  if (deliveryClass === 'special' && !fields.handling)
    throw new HttpError(400, 'Specify the handling requirement before publishing');
}

export interface ProductFields {
  packedWeightG: number | null;
  handling: string | null;
  name: string;
  description: string | null;
  imageUrl: string | null;
  sku: string | null;
  unitLabel: string | null;
  pricePaise: number;
  mrpPaise: number | null;
  isHotFood: boolean;
  isActive: boolean;
  isAvailable: boolean;
  trackStock: boolean;
}

export interface NewProduct extends Partial<ProductFields> {
  categoryId: string;
  name: string;
  pricePaise: number;
  quantity?: number;
}

export type ProductChanges = Partial<ProductFields>;

interface ProductRow {
  packed_weight_g: number | null;
  handling: string | null;
  delivery_class: string;
  id: string;
  category_id: string;
  category_name: string;
  commission_bp: number;
  commission_zero_at_mrp: boolean;
  name: string;
  description: string | null;
  image_url: string | null;
  sku: string | null;
  unit_label: string | null;
  price_paise: string;
  mrp_paise: string | null;
  is_hot_food: boolean;
  is_active: boolean;
  is_available: boolean;
  track_stock: boolean;
  created_at: Date;
  quantity_available: number;
  quantity_reserved: number;
  low_stock_threshold: number;
}

const SELECT = `SELECT p."packed_weight_g", p."handling", c."delivery_class", p."id", p."category_id", c."name" AS "category_name", c."commission_bp",
    c."commission_zero_at_mrp", p."name", p."description", p."image_url", p."sku", p."unit_label",
    p."price_paise", p."mrp_paise", p."is_hot_food", p."is_active", p."is_available",
    p."track_stock", p."created_at", i."quantity_available", i."quantity_reserved",
    i."low_stock_threshold"
  FROM "products" p
  JOIN "categories" c ON c."id" = p."category_id"
  JOIN "inventory" i ON i."product_id" = p."id"`;

/** What the seller keeps from one unit. Same function the order code uses. */
export function priceBreakdown(
  category: { commission_bp: number; commission_zero_at_mrp: boolean },
  pricePaise: number,
  mrpPaise: number | null,
) {
  const commission = commissionPaise(pricePaise, category, pricePaise, mrpPaise);
  const zeroAtMrp = category.commission_zero_at_mrp && mrpPaise !== null && pricePaise === mrpPaise;
  return {
    commissionBp: zeroAtMrp ? 0 : category.commission_bp,
    commissionPaise: commission,
    sellerReceivesPaise: pricePaise - commission,
  };
}

function toStock(row: ProductRow) {
  return {
    onHand: row.quantity_available + row.quantity_reserved,
    available: row.quantity_available,
    reserved: row.quantity_reserved,
    lowStockThreshold: row.low_stock_threshold,
    isLow: row.track_stock && row.quantity_available <= row.low_stock_threshold,
  };
}

function toProduct(row: ProductRow) {
  const price = Number(row.price_paise);
  const mrp = row.mrp_paise === null ? null : Number(row.mrp_paise);
  return {
    productId: row.id,
    categoryId: row.category_id,
    categoryName: row.category_name,
    packedWeightG: row.packed_weight_g,
    handling: row.handling,
    deliveryClass: row.handling ? 'special' : row.delivery_class,
    name: row.name,
    description: row.description,
    imageUrl: row.image_url,
    sku: row.sku,
    unitLabel: row.unit_label,
    pricePaise: price,
    mrpPaise: mrp,
    isHotFood: row.is_hot_food,
    isActive: row.is_active,
    isAvailable: row.is_available,
    trackStock: row.track_stock,
    // Per ONE unit. A real order rounds per line, so it can differ by a paisa.
    ...priceBreakdown(row, price, mrp),
    stock: toStock(row),
    createdAt: row.created_at,
  };
}

function checkPrice(pricePaise: number, mrpPaise: number | null): void {
  if (mrpPaise !== null && pricePaise > mrpPaise) {
    throw new HttpError(400, 'Price cannot be higher than MRP');
  }
}

/** Turn known database refusals into clear answers. */
function mapDbError(err: unknown): never {
  const e = err as { code?: string; constraint?: string };
  if (e.code === '23505' && e.constraint === 'products_shop_sku_key') {
    throw new HttpError(409, 'You already use this SKU in your shop');
  }
  if (e.code === '23514' && e.constraint === 'products_no_active_perishables') {
    throw new HttpError(409, 'This product cannot be sold');
  }
  if (e.code === '23514' && e.constraint === 'products_price_not_above_mrp') {
    throw new HttpError(400, 'Price cannot be higher than MRP');
  }
  throw err;
}

export class ProductService {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** The shop this user owns or manages (staff cannot manage products). */
  private async shopFor(
    db: Pool | PoolClient,
    userId: string,
    requireApproved: boolean,
  ): Promise<string> {
    const res = await db.query<{ id: string; onboarding_status: string; is_active: boolean }>(
      `SELECT s."id", s."onboarding_status", s."is_active"
       FROM "shops" s JOIN "shop_members" m ON m."shop_id" = s."id"
       WHERE m."user_id" = $1 AND m."is_active" = true AND m."member_role" IN ('owner','manager')
       ORDER BY s."created_at" LIMIT 1`,
      [userId],
    );
    const shop = res.rows[0];
    if (!shop) throw new HttpError(404, 'You have no shop yet');
    if (requireApproved && (shop.onboarding_status !== 'approved' || !shop.is_active)) {
      throw new HttpError(409, 'Your shop must be approved before you can manage products');
    }
    return shop.id;
  }

  private async getOne(db: Pool | PoolClient, shopId: string, productId: string) {
    const res = await db.query<ProductRow>(`${SELECT} WHERE p."id" = $1 AND p."shop_id" = $2`, [
      productId,
      shopId,
    ]);
    const row = res.rows[0];
    if (!row) throw new HttpError(404, 'Product not found');
    return row;
  }

  async categories() {
    const res = await this.pool.query<{
      id: string;
      parent_id: string | null;
      delivery_class: string;
      default_weight_g: number | null;
      name: string;
      slug: string;
      commission_bp: number;
      commission_zero_at_mrp: boolean;
      is_hot_food: boolean;
    }>(
      `SELECT "id", "parent_id", "name", "slug", "commission_bp", "commission_zero_at_mrp",
              "is_hot_food", delivery_class, default_weight_g FROM "categories" ORDER BY "name"`,
    );
    return {
      categories: res.rows.map((r) => ({
        categoryId: r.id,
        parentId: r.parent_id,
        deliveryClass: r.delivery_class,
        defaultWeightG: r.default_weight_g,
        name: r.name,
        slug: r.slug,
        commissionBp: r.commission_bp,
        commissionZeroAtMrp: r.commission_zero_at_mrp,
        isHotFood: r.is_hot_food,
      })),
    };
  }

  async list(userId: string, limit: number, offset: number) {
    const shopId = await this.shopFor(this.pool, userId, false);
    const res = await this.pool.query<ProductRow>(
      `${SELECT} WHERE p."shop_id" = $1 ORDER BY p."created_at", p."id" LIMIT $2 OFFSET $3`,
      [shopId, limit, offset],
    );
    const total = await this.pool.query<{ n: number }>(
      'SELECT count(*)::int AS "n" FROM "products" WHERE "shop_id" = $1',
      [shopId],
    );
    return { products: res.rows.map(toProduct), total: total.rows[0]!.n, limit, offset };
  }

  async get(userId: string, productId: string) {
    const shopId = await this.shopFor(this.pool, userId, false);
    return toProduct(await this.getOne(this.pool, shopId, productId));
  }

  /** Shows the seller what they will receive, before anything is saved. */
  async preview(userId: string, categoryId: string, pricePaise: number, mrpPaise: number | null) {
    await this.shopFor(this.pool, userId, false);
    checkPrice(pricePaise, mrpPaise);
    const res = await this.pool.query<{ commission_bp: number; commission_zero_at_mrp: boolean }>(
      'SELECT "commission_bp", "commission_zero_at_mrp" FROM "categories" WHERE "id" = $1',
      [categoryId],
    );
    if (!res.rows[0]) throw new HttpError(400, 'Unknown category');
    return { pricePaise, mrpPaise, ...priceBreakdown(res.rows[0], pricePaise, mrpPaise) };
  }

  async create(userId: string, input: NewProduct) {
    const fields: ProductFields = {
      name: input.name,
      packedWeightG: input.packedWeightG ?? null,
      handling: input.handling ?? null,
      description: input.description ?? null,
      imageUrl: input.imageUrl ?? null,
      sku: input.sku ?? null,
      unitLabel: input.unitLabel ?? null,
      pricePaise: input.pricePaise,
      mrpPaise: input.mrpPaise ?? null,
      isHotFood: input.isHotFood ?? false,
      isActive: input.isActive ?? true,
      isAvailable: input.isAvailable ?? true,
      trackStock: input.trackStock ?? true,
    };
    checkPrice(fields.pricePaise, fields.mrpPaise);
    try {
      return await this.transaction(async (client) => {
        const shopId = await this.shopFor(client, userId, true);
        const cat = await client.query('SELECT delivery_class FROM "categories" WHERE "id" = $1 FOR SHARE', [
          input.categoryId,
        ]);
        if (cat.rowCount !== 1) throw new HttpError(400, 'Unknown category');
        validateLoad(fields, cat.rows[0].delivery_class);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO "products"
             ("shop_id", "category_id", "name", "description", "image_url", "sku", "unit_label",
              "price_paise", "mrp_paise", "is_hot_food", "is_active", "is_available", "track_stock", packed_weight_g, handling)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING "id"`,
          [
            shopId,
            input.categoryId,
            fields.name,
            fields.description,
            fields.imageUrl,
            fields.sku,
            fields.unitLabel,
            fields.pricePaise,
            fields.mrpPaise,
            fields.isHotFood,
            fields.isActive,
            fields.isAvailable,
            fields.trackStock, fields.packedWeightG, fields.handling,
          ],
        );
        const productId = ins.rows[0]!.id;
        // The inventory row is created by a trigger on insert.
        const quantity = input.quantity ?? 0;
        if (quantity > 0) {
          await this.writeOnHand(client, userId, productId, quantity, null, 'Initial stock');
        }
        return toProduct(await this.getOne(client, shopId, productId));
      });
    } catch (err) {
      return mapDbError(err);
    }
  }

  async update(userId: string, productId: string, changes: ProductChanges) {
    try {
      return await this.transaction(async (client) => {
        const shopId = await this.shopFor(client, userId, true);
        // Lock the row; the shop filter means another shop's product is "not found".
        const locked = await client.query(
          'SELECT 1 FROM "products" WHERE "id" = $1 AND "shop_id" = $2 FOR UPDATE',
          [productId, shopId],
        );
        if (locked.rowCount !== 1) throw new HttpError(404, 'Product not found');
        const current = await this.getOne(client, shopId, productId);
        const before = toProduct(current);
        const rule = await client.query('SELECT delivery_class FROM categories WHERE id=$1 FOR SHARE', [current.category_id]);

        const next: ProductFields = {
          name: changes.name ?? before.name,
          packedWeightG: changes.packedWeightG === undefined ? before.packedWeightG : changes.packedWeightG,
          handling: changes.handling === undefined ? before.handling : changes.handling,
          description: changes.description === undefined ? before.description : changes.description,
          imageUrl: changes.imageUrl === undefined ? before.imageUrl : changes.imageUrl,
          sku: changes.sku === undefined ? before.sku : changes.sku,
          unitLabel: changes.unitLabel === undefined ? before.unitLabel : changes.unitLabel,
          pricePaise: changes.pricePaise ?? before.pricePaise,
          mrpPaise: changes.mrpPaise === undefined ? before.mrpPaise : changes.mrpPaise,
          isHotFood: changes.isHotFood ?? before.isHotFood,
          isActive: changes.isActive ?? before.isActive,
          isAvailable: changes.isAvailable ?? before.isAvailable,
          trackStock: changes.trackStock ?? before.trackStock,
        };
        validateLoad(next, rule.rows[0].delivery_class);
        checkPrice(next.pricePaise, next.mrpPaise);

        await client.query(
          `UPDATE "products" SET "name"=$3, "description"=$4, "image_url"=$5, "sku"=$6,
             "unit_label"=$7, "price_paise"=$8, "mrp_paise"=$9, "is_hot_food"=$10,
             "is_active"=$11, "is_available"=$12, "track_stock"=$13, packed_weight_g=$14, handling=$15
           WHERE "id" = $1 AND "shop_id" = $2`,
          [
            productId,
            shopId,
            next.name,
            next.description,
            next.imageUrl,
            next.sku,
            next.unitLabel,
            next.pricePaise,
            next.mrpPaise,
            next.isHotFood,
            next.isActive,
            next.isAvailable,
            next.trackStock, next.packedWeightG, next.handling,
          ],
        );

        // Every change is audited: price disputes need the old value.
        const changedKeys = (Object.keys(next) as (keyof ProductFields)[]).filter(
          (key) => next[key] !== before[key],
        );
        if (changedKeys.length > 0) {
          const pick = (source: Record<string, unknown>) =>
            Object.fromEntries(changedKeys.map((key) => [key, source[key]]));
          await client.query(
            `INSERT INTO "audit_logs"
               ("actor_id", "action", "entity_type", "entity_id", "before_data", "after_data")
             VALUES ($1, 'product_updated', 'product', $2, $3::jsonb, $4::jsonb)`,
            [
              userId,
              productId,
              JSON.stringify(pick(before)),
              JSON.stringify(pick(next as unknown as Record<string, unknown>)),
            ],
          );
        }
        return toProduct(await this.getOne(client, shopId, productId));
      });
    } catch (err) {
      return mapDbError(err);
    }
  }

  /**
   * Set how many units are physically in the shop. Units held by open orders stay
   * reserved, so available = onHand - reserved. Caller holds the transaction.
   */
  private async writeOnHand(
    client: PoolClient,
    userId: string,
    productId: string,
    onHand: number,
    lowStockThreshold: number | null,
    note: string | null,
  ) {
    const res = await client.query<{ a: number; r: number }>(
      `SELECT "quantity_available" AS "a", "quantity_reserved" AS "r"
       FROM "inventory" WHERE "product_id" = $1 FOR UPDATE`,
      [productId],
    );
    const row = res.rows[0];
    if (!row) throw new HttpError(404, 'Product not found');
    const available = onHand - row.r;
    if (available < 0) {
      throw new HttpError(409, `${row.r} units are held by open orders; stock cannot be lower`);
    }
    await client.query(
      `UPDATE "inventory" SET "quantity_available" = $2,
         "low_stock_threshold" = COALESCE($3, "low_stock_threshold")
       WHERE "product_id" = $1`,
      [productId, available, lowStockThreshold],
    );
    const delta = available - row.a;
    if (delta !== 0) {
      await client.query(
        `INSERT INTO "inventory_movements"
           ("product_id", "actor_id", "movement_type", "available_delta", "reserved_delta",
            "available_after", "reserved_after", "note")
         VALUES ($1, $2, 'adjust', $3, 0, $4, $5, $6)`,
        [productId, userId, delta, available, row.r, note],
      );
    }
  }

  async setStock(
    userId: string,
    productId: string,
    input: { onHand: number; lowStockThreshold?: number; note?: string },
  ) {
    return this.transaction(async (client) => {
      const shopId = await this.shopFor(client, userId, true);
      const owned = await client.query(
        'SELECT 1 FROM "products" WHERE "id" = $1 AND "shop_id" = $2',
        [productId, shopId],
      );
      if (owned.rowCount !== 1) throw new HttpError(404, 'Product not found');
      await this.writeOnHand(
        client,
        userId,
        productId,
        input.onHand,
        input.lowStockThreshold ?? null,
        input.note ?? null,
      );
      return toProduct(await this.getOne(client, shopId, productId));
    });
  }

  async movements(userId: string, productId: string, limit: number) {
    const shopId = await this.shopFor(this.pool, userId, false);
    await this.getOne(this.pool, shopId, productId);
    const res = await this.pool.query<{
      id: string;
      movement_type: string;
      available_delta: number;
      reserved_delta: number;
      available_after: number;
      reserved_after: number;
      note: string | null;
      created_at: Date;
    }>(
      `SELECT "id", "movement_type", "available_delta", "reserved_delta", "available_after",
              "reserved_after", "note", "created_at"
       FROM "inventory_movements" WHERE "product_id" = $1 ORDER BY "id" DESC LIMIT $2`,
      [productId, limit],
    );
    return {
      movements: res.rows.map((m) => ({
        movementId: Number(m.id),
        type: m.movement_type,
        availableDelta: m.available_delta,
        reservedDelta: m.reserved_delta,
        availableAfter: m.available_after,
        reservedAfter: m.reserved_after,
        note: m.note,
        createdAt: m.created_at,
      })),
    };
  }
}
