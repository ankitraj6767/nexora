-- ============================================================================
-- V1017 - An unsent message is allowed to have no content
--
-- V1007 wrote:
--
--   CONSTRAINT messaging_message_has_content CHECK (
--       body IS NOT NULL OR media_asset_id IS NOT NULL OR kind = 'SYSTEM')
--
-- which is right for a message being sent and wrong for one being unsent. "Delete
-- for everyone" has to CLEAR the body and the media pointer — a soft delete that
-- keeps the text is not an unsend, it is a flag, and the text stays one query away
-- from anybody with database access. Clearing both leaves a TEXT row with no content,
-- which the constraint refuses.
--
-- How this presented, because it is worth recording: the service completed and logged
-- "Message ... unsent by ...", and the request then returned 409 CONFLICT. The failure
-- was at COMMIT, after every line of application code had succeeded, so the log
-- claimed the unsend had happened and the row still held the message. Any test that
-- asserted only on the HTTP status would have been written to expect the 409.
-- scripts/smoke-messaging.sh caught it by reading the body back through the ordinary
-- history endpoint and asserting it was gone.
--
-- The fix is to the constraint rather than to the unsend. The alternatives were both
-- worse:
--   - keeping the body and hiding it in the projection: the product would be claiming
--     a deletion it had not performed;
--   - writing a placeholder body: a fabricated message attributed to a real person.
--
-- References:
--   backend/api/.../messaging/domain/MessageEntity.java#deleteForEveryone
--   backend/api/.../messaging/api/MessageView.java#tombstone
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Widened, so NOT VALID is sound: every row that satisfied the old predicate
-- satisfies the new one, because the new one is the old one OR-ed with a further
-- alternative. A plain ADD CONSTRAINT would take ACCESS EXCLUSIVE and scan all
-- sixteen partitions of the highest-write table in the system to prove something that
-- is true by construction.
--
-- A future NARROWING of this constraint must not copy the NOT VALID.
-- ---------------------------------------------------------------------------

ALTER TABLE messaging_message
    DROP CONSTRAINT messaging_message_has_content;

ALTER TABLE messaging_message
    ADD CONSTRAINT messaging_message_has_content CHECK (
        body IS NOT NULL
        OR media_asset_id IS NOT NULL
        OR kind = 'SYSTEM'
        -- An unsend clears both. The row survives so the thread renders a tombstone in
        -- the right position and so a report filed before the unsend keeps its evidence.
        OR deleted_at IS NOT NULL
    ) NOT VALID;

COMMENT ON CONSTRAINT messaging_message_has_content ON messaging_message IS
    'A live message must carry a body or media (or be a SYSTEM notice). An unsent message is exempt '
    'because "delete for everyone" clears both — see V1017.';
