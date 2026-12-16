import type { PoolClient } from 'pg';
import { ForbiddenError } from '../errors.js';

// Call inside the decision transaction. Super Admins may handle their own shops
// while the founding team is small. Remove this single exception if policy changes.
export async function checkShopDecision(client: PoolClient, actor: string, shop: string) {
  const result = await client.query(
    `SELECT s.seller_user_id=$1 OR EXISTS(
 SELECT 1 FROM shop_members m WHERE m.shop_id=s.id AND m.user_id=$1 AND m.is_active
 ) AS affiliated, EXISTS(SELECT 1 FROM admin_accounts a WHERE a.user_id=$1 AND a.enabled AND a.is_super) AS exempt
 FROM shops s WHERE s.id=$2 FOR UPDATE OF s`,
    [actor, shop],
  );
  const row = result.rows[0];
  if (row?.affiliated && !row.exempt)
    throw new ForbiddenError('Another administrator must review this shop');
}
