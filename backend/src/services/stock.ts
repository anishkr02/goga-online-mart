import type { PoolClient } from 'pg';

/** Give back exactly what an order reserved. Call with the order row locked. */
export async function releaseOrderStock(
  client: PoolClient,
  orderId: string,
  shopOrderId?: string,
): Promise<void> {
  // Product order keeps two releases from deadlocking.
  const reserved = await client.query<{ product_id: string; shop_order_id: string; qty: number }>(
    `SELECT m."product_id", m."shop_order_id", m."reserved_delta" AS "qty"
     FROM "inventory_movements" m JOIN "shop_orders" so ON so."id" = m."shop_order_id"
     WHERE so."order_id" = $1 AND m."movement_type" = 'reserve'
       AND ($2::uuid IS NULL OR so.id=$2)
       AND NOT EXISTS (SELECT 1 FROM inventory_movements x WHERE x.shop_order_id=so.id
                       AND x.product_id=m.product_id AND x.movement_type='release')
     ORDER BY m."product_id"`,
    [orderId, shopOrderId ?? null],
  );
  for (const line of reserved.rows) {
    const after = await client.query<{ a: number; r: number }>(
      `UPDATE "inventory"
       SET "quantity_available" = "quantity_available" + $2,
           "quantity_reserved" = "quantity_reserved" - $2
       WHERE "product_id" = $1
       RETURNING "quantity_available" AS "a", "quantity_reserved" AS "r"`,
      [line.product_id, line.qty],
    );
    await client.query(
      `INSERT INTO "inventory_movements"
         ("product_id", "movement_type", "available_delta", "reserved_delta",
          "available_after", "reserved_after", "shop_order_id")
       VALUES ($1, 'release', $2, $3, $4, $5, $6)`,
      [
        line.product_id,
        line.qty,
        -line.qty,
        after.rows[0]!.a,
        after.rows[0]!.r,
        line.shop_order_id,
      ],
    );
  }
}
