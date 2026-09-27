package com.nexora.identity.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * {@code identity_handle_history} ({@code V1002}): every handle change, retained for case-bound staff and for the
 * two rules below. The table has existed since the identity schema and nothing wrote it, because there was no way to
 * change a handle.
 */
@Repository
public class HandleHistoryStore {

    private final JdbcTemplate jdbc;

    public HandleHistoryStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * @param previousSkeleton the confusable skeleton of {@code previousHandle}, so the release hold covers its
     *                         look-alikes and not only the exact string (V1034)
     */
    public void record(UUID id, UUID userId, String previousHandle, String previousSkeleton, String newHandle,
                       Instant at) {
        jdbc.update("""
                INSERT INTO identity_handle_history
                       (id, user_id, previous_handle, previous_handle_skeleton, new_handle, changed_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """, id, userId, previousHandle, previousSkeleton, newHandle, at.atOffset(java.time.ZoneOffset.UTC));
    }

    /** When the account last changed its handle — the cooldown's only input. Served by the (user_id, changed_at) index. */
    public Optional<Instant> lastChangedAt(UUID userId) {
        List<Timestamp> rows = jdbc.queryForList("""
                SELECT changed_at FROM identity_handle_history
                 WHERE user_id = ? ORDER BY changed_at DESC LIMIT 1
                """, Timestamp.class, userId);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst().toInstant());
    }

    /**
     * Whether some <em>other</em> account gave up this handle since {@code since}.
     *
     * <p>The release hold. A handle somebody has just left is the most valuable one to impersonate them with —
     * every old link, screenshot and mention still points at it — so for a while it stays reserved for the account
     * that left it, which may take it back. Served by {@code identity_handle_history_previous_idx}.
     */
    public boolean releasedByAnotherSince(String handle, String skeleton, UUID excludingUserId, Instant since) {
        // A look-alike of a released handle is held too: @nexora_he1p must not become available the moment
        // @nexora_help is given up, which is exactly when impersonating its owner is most valuable. Rows written
        // before V1034 have no skeleton and match on the exact handle only.
        Integer count = excludingUserId == null
                ? jdbc.queryForObject("""
                        SELECT count(*) FROM identity_handle_history
                         WHERE (previous_handle = ? OR previous_handle_skeleton = ?) AND changed_at >= ?
                        """, Integer.class, handle, skeleton, since.atOffset(java.time.ZoneOffset.UTC))
                : jdbc.queryForObject("""
                        SELECT count(*) FROM identity_handle_history
                         WHERE (previous_handle = ? OR previous_handle_skeleton = ?) AND changed_at >= ?
                           AND user_id <> ?
                        """, Integer.class, handle, skeleton, since.atOffset(java.time.ZoneOffset.UTC),
                        excludingUserId);
        return count != null && count > 0;
    }
}
