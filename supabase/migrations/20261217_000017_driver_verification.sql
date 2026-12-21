BEGIN;
ALTER TABLE driver_profiles
 ADD COLUMN review_version uuid NOT NULL DEFAULT gen_random_uuid(),
 ADD COLUMN review_state text NOT NULL DEFAULT 'initial' CHECK(review_state IN ('initial','submitted','changes','verified')),
 ADD COLUMN review_note text;
ALTER TABLE driver_documents ADD COLUMN expires_on date, ADD COLUMN demo_image bytea;
CREATE UNIQUE INDEX demo_document_type ON driver_documents(driver_id,doc_type) WHERE demo_image IS NOT NULL;
ALTER TABLE payout_accounts ADD COLUMN demo_driver boolean NOT NULL DEFAULT false,
 ADD COLUMN demo_failed boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT simulated_destination CHECK (NOT demo_driver OR
 (holder_name='Demo driver' AND coalesce(upi_id_cipher,bank_account_cipher)='SIMULATED' AND (verified_at IS NULL OR test_transfer_ref='MOCK-'||id::text)));
CREATE UNIQUE INDEX demo_driver_destination ON payout_accounts(owner_user_id) WHERE demo_driver AND is_active;
COMMIT;
