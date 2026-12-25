-- Stable history includes unsent tombstones as well as live message rows.
-- Create the partitioned parent index so every child uses the same ordering.
-- PostgreSQL does not support CREATE INDEX CONCURRENTLY on a partitioned parent;
-- apply during the normal migration maintenance window before serving the new route.
CREATE INDEX messaging_message_history_keyset_idx
    ON messaging_message (conversation_id, created_at DESC, id DESC);
