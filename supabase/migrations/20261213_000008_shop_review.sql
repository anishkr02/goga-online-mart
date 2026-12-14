-- NijoMart migration 8: tell a seller why their shop application was rejected.
BEGIN;

ALTER TABLE shops ADD COLUMN rejection_reason text;

COMMIT;
