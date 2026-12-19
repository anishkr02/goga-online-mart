import { checkShopDecision } from './shop-review-policy.js';
import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../errors.js';

export interface ShopApplication {
  name: string;
  addressText: string;
  lat: number;
  lng: number;
  phone?: string;
  landmark?: string;
  description?: string;
}

export interface ShopChanges {
  isOpen?: boolean;
  phone?: string;
  description?: string;
  openingTime?: string;
  closingTime?: string;
}

interface ShopRow {
  id: string;
  name: string;
  phone: string | null;
  address_text: string;
  landmark: string | null;
  description: string | null;
  lat: number;
  lng: number;
  onboarding_status: string;
  rejection_reason: string | null;
  is_open: boolean;
  is_active: boolean;
  opening_time: string | null;
  closing_time: string | null;
}

const COLUMNS = `s."id", s."name", s."phone", s."address_text", s."landmark", s."description",
  s."lat", s."lng", s."onboarding_status", s."rejection_reason", s."is_open", s."is_active",
  s."opening_time", s."closing_time"`;

function toShop(row: ShopRow) {
  return {
    shopId: row.id,
    name: row.name,
    phone: row.phone,
    addressText: row.address_text,
    landmark: row.landmark,
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    status: row.onboarding_status,
    rejectionReason: row.rejection_reason,
    isOpen: row.is_open,
    openingTime: row.opening_time,
    closingTime: row.closing_time,
  };
}

export class ShopService {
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

  /** The shop this user owns or manages. Staff cannot change shop settings. */
  private async findOwn(db: Pool | PoolClient, userId: string): Promise<(ShopRow & { memberRole: 'owner' | 'manager' }) | undefined> {
    const res = await db.query<ShopRow & { memberRole: 'owner' | 'manager' }>(
      `SELECT ${COLUMNS}, m.member_role AS "memberRole" FROM "shops" s JOIN "shop_members" m ON m."shop_id" = s."id"
       WHERE m."user_id" = $1 AND m."is_active" = true AND m."member_role" IN ('owner','manager')
       ORDER BY s."created_at" LIMIT 1`,
      [userId],
    );
    return res.rows[0];
  }

  async apply(userId: string, input: ShopApplication) {
    return this.transaction(async (client) => {
      // Lock the user so a double tap cannot create two shops.
      await client.query('SELECT 1 FROM "users" WHERE "id" = $1 FOR NO KEY UPDATE', [userId]);
      const existing = await this.findOwn(client, userId);
      if (existing && existing.onboarding_status !== 'rejected') {
        throw new HttpError(409, 'You already have a shop application');
      }
      const values = [
        input.name,
        input.phone ?? null,
        input.addressText,
        input.lat,
        input.lng,
        input.landmark ?? null,
        input.description ?? null,
      ];
      let shopId = existing?.id;
      if (shopId) {
        await client.query(
          `UPDATE "shops" SET "name" = $1, "phone" = $2, "address_text" = $3, "lat" = $4,
             "lng" = $5, "landmark" = $6, "description" = $7,
             "onboarding_status" = 'pending_verification', "rejection_reason" = NULL
           WHERE "id" = $8`,
          [...values, shopId],
        );
      } else {
        const res = await client.query<{ id: string }>(
          `INSERT INTO "shops" ("name", "phone", "address_text", "lat", "lng", "landmark",
             "description", "seller_user_id", "onboarding_status")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending_verification') RETURNING "id"`,
          [...values, userId],
        );
        shopId = res.rows[0]!.id;
        await client.query(
          `INSERT INTO "shop_members" ("shop_id", "user_id", "member_role")
           VALUES ($1, $2, 'owner')`,
          [shopId, userId],
        );
      }
      return toShop((await this.findOwn(client, userId))!);
    });
  }

  async getOwn(userId: string) {
    const shop = await this.findOwn(this.pool, userId);
    if (shop) return { ...toShop(shop), memberRole: shop.memberRole };

    // Staff can enter the order workspace without getting a management profile.
    // Keep findOwn restricted because it is also used to authorize writes.
    const staff = await this.pool.query(
      `SELECT s.id AS "shopId", s.name, s.address_text AS "addressText",
              s.is_open AS "isOpen", s.onboarding_status AS status, m.member_role AS "memberRole"
         FROM shops s JOIN shop_members m ON m.shop_id=s.id
        WHERE m.user_id=$1 AND m.is_active AND m.member_role='staff'
          AND s.is_active AND s.onboarding_status='approved'
        ORDER BY s.created_at, s.id LIMIT 1`,
      [userId],
    );
    if (!staff.rowCount) throw new HttpError(404, 'You have no shop yet');
    return staff.rows[0];
  }

  async updateOwn(userId: string, changes: ShopChanges) {
    const shop = await this.findOwn(this.pool, userId);
    if (!shop) throw new HttpError(404, 'You have no shop yet');
    // The approval check is part of the update, so it cannot race a rejection.
    const res = await this.pool.query(
      `UPDATE "shops" SET
         "is_open" = COALESCE($2, "is_open"),
         "phone" = COALESCE($3, "phone"),
         "description" = COALESCE($4, "description"),
         "opening_time" = COALESCE($5::time, "opening_time"),
         "closing_time" = COALESCE($6::time, "closing_time")
       WHERE "id" = $1
         AND ($2 IS NOT TRUE OR ("onboarding_status" = 'approved' AND "is_active" AND failure_paused_at IS NULL))`,
      [
        shop.id,
        changes.isOpen ?? null,
        changes.phone ?? null,
        changes.description ?? null,
        changes.openingTime ?? null,
        changes.closingTime ?? null,
      ],
    );
    if (res.rowCount !== 1) {
      throw new HttpError(409, 'Your shop must be approved before it can open');
    }
    return this.getOwn(userId);
  }

  async listForAdmin(status: string) {
    const res = await this.pool.query<ShopRow & { owner_phone: string }>(
      `SELECT ${COLUMNS}, u."phone" AS "owner_phone"
       FROM "shops" s JOIN "users" u ON u."id" = s."seller_user_id"
       WHERE s."onboarding_status" = $1 ORDER BY s."created_at" LIMIT 100`,
      [status],
    );
    return { shops: res.rows.map((row) => ({ ...toShop(row), ownerPhone: row.owner_phone })) };
  }

  /** Approve or reject a waiting application. Every decision is audited. */
  async review(
    adminId: string,
    shopId: string,
    decision: 'approved' | 'rejected',
    reason: string | null,
  ) {
    return this.transaction(async (client) => {
      const res = await client.query<ShopRow>(
        `SELECT ${COLUMNS} FROM "shops" s WHERE s."id" = $1 FOR UPDATE`,
        [shopId],
      );
      const shop = res.rows[0];
      if (!shop) throw new HttpError(404, 'Shop not found');
      await checkShopDecision(client, adminId, shopId);
      if (shop.onboarding_status === decision) return toShop(shop);
      if (shop.onboarding_status !== 'pending_verification') {
        throw new HttpError(409, 'This shop is not waiting for review');
      }
      await client.query(
        `UPDATE "shops" SET "onboarding_status" = $2, "rejection_reason" = $3 WHERE "id" = $1`,
        [shopId, decision, reason],
      );
      await client.query(
        `INSERT INTO "audit_logs"
           ("actor_id", "action", "entity_type", "entity_id", "before_data", "after_data")
         VALUES ($1, $2, 'shop', $3, $4::jsonb, $5::jsonb)`,
        [
          adminId,
          `shop_${decision}`,
          shopId,
          JSON.stringify({ status: shop.onboarding_status }),
          JSON.stringify({ status: decision, reason }),
        ],
      );
      return toShop({ ...shop, onboarding_status: decision, rejection_reason: reason });
    });
  }
}
