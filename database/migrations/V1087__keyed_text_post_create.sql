-- Durable opt-in text creation receipts, not a general replay cache.
-- No existing rows are rewritten. The normal post id is retained even if a post is removed
-- during the key window; deliberately no post foreign key or cascading re-creation.
CREATE TABLE posts_text_create_receipt (
    owner_id uuid NOT NULL,
    client_request_id uuid NOT NULL,
    post_id uuid NOT NULL,
    request_fingerprint bytea NOT NULL,
    receipt_fingerprint bytea NOT NULL,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    CONSTRAINT posts_text_create_receipt_pkey PRIMARY KEY (owner_id, client_request_id),
    CONSTRAINT posts_text_create_receipt_digest_size
        CHECK (octet_length(request_fingerprint) = 32 AND octet_length(receipt_fingerprint) = 32),
    CONSTRAINT posts_text_create_receipt_expiry CHECK (expires_at > created_at)
);
CREATE INDEX posts_text_create_receipt_expiry_idx
    ON posts_text_create_receipt (expires_at, owner_id, client_request_id);
COMMENT ON TABLE posts_text_create_receipt IS
    'Private opt-in owner text-create correlation, bounded UUIDv7 lifetime. No body or response copy.';
