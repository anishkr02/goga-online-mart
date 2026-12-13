import type { PoolClient } from 'pg';

/** One balanced two-line posting. The unique key stops it being posted twice. */
export async function postLedger(
  client: PoolClient,
  posting: {
    kind: string;
    orderId: string;
    key: string;
    debit: string;
    credit: string;
    amountPaise: number;
  },
): Promise<void> {
  const txn = await client.query<{ id: string }>(
    `INSERT INTO "ledger_transactions" ("kind", "ref_type", "ref_id", "idempotency_key")
     VALUES ($1, 'order', $2, $3) RETURNING "id"`,
    [posting.kind, posting.orderId, posting.key],
  );
  await client.query(
    `INSERT INTO "ledger_entries" ("txn_id", "account_id", "debit_paise", "credit_paise")
     SELECT $1, "id",
            CASE WHEN "code" = $3 THEN $2::bigint ELSE 0 END,
            CASE WHEN "code" = $4 THEN $2::bigint ELSE 0 END
     FROM "ledger_accounts" WHERE "code" IN ($3, $4) AND "owner_id" IS NULL`,
    [txn.rows[0]!.id, posting.amountPaise, posting.debit, posting.credit],
  );
}
