BEGIN;
ALTER TABLE payout_lines DROP CONSTRAINT payout_lines_ref_type_check;
ALTER TABLE payout_lines ADD CONSTRAINT payout_lines_ref_type_check CHECK
 (ref_type IN ('shop_order','refund_adjustment','carry_forward','manual_adjustment','driver_earning'));
ALTER TABLE payouts ADD COLUMN simulated boolean NOT NULL DEFAULT false,
 ADD COLUMN due_at timestamptz,
 ADD COLUMN failure_reason text,
 ADD CONSTRAINT simulated_driver_batch CHECK (NOT simulated OR
 (kind='driver' AND payout_account_id IS NULL AND due_at IS NOT NULL AND net_paise>0 AND
 (status<>'paid' OR (paid_by IS NOT NULL AND utr_ref='MOCK-'||id::text))));
CREATE UNIQUE INDEX driver_sim_cutoff ON payouts(owner_user_id,cutoff_at) WHERE simulated;
CREATE UNIQUE INDEX driver_sim_ref ON payouts(utr_ref) WHERE simulated AND utr_ref IS NOT NULL;
INSERT INTO ledger_accounts(code,name,type) VALUES
 ('SIM_DRIVER_COST','Simulated driver compensation','expense'),
 ('SIM_DRIVER_DUE','Simulated driver liability','liability'),
 ('SIM_DRIVER_FUNDS','Simulated settlement funds','asset');
COMMIT;
