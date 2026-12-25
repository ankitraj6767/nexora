-- New keyed sends are idempotent; historical correlation ids are not evidence of a receipt.
-- No existing row is rewritten or deduplicated. Keep legacy keys visible for ambiguous retry detection.
ALTER TABLE messaging_message
    ADD COLUMN send_fingerprint varchar(64),
    ADD COLUMN send_delivered boolean,
    ADD COLUMN send_request_id uuid;
CREATE INDEX messaging_message_client_lookup_idx
    ON messaging_message (conversation_id, sender_id, client_id)
    WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX messaging_message_send_receipt_unique
    ON messaging_message (conversation_id, sender_id, client_id)
    WHERE send_fingerprint IS NOT NULL;
COMMENT ON COLUMN messaging_message.send_fingerprint IS
    'Canonical request digest for new keyed sends; cleared on edit and unsend. Legacy or cleared receipts cannot be replayed.';
