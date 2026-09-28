package com.nexora.socialgraph.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** JDBC access to {@code socialgraph_invite} and {@code socialgraph_invite_redemption}. */
@Component
public class InviteStore {

    private static final String COLUMNS = "id, inviter_id, max_uses, use_count, expires_at, revoked_at, created_at";

    /** A link that can still be redeemed. The one definition, shared by lookup and the use counter. */
    private static final String LIVE = " revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)"
            + " AND (max_uses IS NULL OR use_count < max_uses)";

    private final JdbcTemplate jdbc;

    public InviteStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    // ------------------------------------------------------------------ links

    public void insert(UUID id, UUID inviterId, byte[] tokenHash, Integer maxUses, Instant expiresAt, Instant now) {
        jdbc.update("""
                INSERT INTO socialgraph_invite (id, inviter_id, token_hash, max_uses, expires_at, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """, id, inviterId, tokenHash, maxUses, ts(expiresAt), Timestamp.from(now));
    }

    public Optional<Row> findLive(byte[] tokenHash, Instant now) {
        return jdbc.query("SELECT " + COLUMNS + " FROM socialgraph_invite WHERE token_hash = ? AND" + LIVE,
                InviteStore::row, tokenHash, Timestamp.from(now)).stream().findFirst();
    }

    public Optional<Row> findOwned(UUID id, UUID inviterId) {
        return jdbc.query("SELECT " + COLUMNS + " FROM socialgraph_invite WHERE id = ? AND inviter_id = ?",
                InviteStore::row, id, inviterId).stream().findFirst();
    }

    /** The owner's links, newest first. {@code created_at} is written at millisecond precision, so the cursor is exact. */
    public List<Row> listOwned(UUID inviterId, Instant cursorAt, UUID cursorId, int fetch) {
        if (cursorAt == null || cursorId == null) {
            return jdbc.query("SELECT " + COLUMNS + " FROM socialgraph_invite WHERE inviter_id = ?"
                    + " ORDER BY created_at DESC, id DESC LIMIT ?", InviteStore::row, inviterId, fetch);
        }
        return jdbc.query("SELECT " + COLUMNS + " FROM socialgraph_invite WHERE inviter_id = ?"
                        + " AND (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?",
                InviteStore::row, inviterId, Timestamp.from(cursorAt), cursorId, fetch);
    }

    /** Revokes; a no-op on a link that is already revoked. */
    public void revoke(UUID id, UUID inviterId, Instant now) {
        jdbc.update("UPDATE socialgraph_invite SET revoked_at = ? WHERE id = ? AND inviter_id = ? AND revoked_at IS NULL",
                Timestamp.from(now), id, inviterId);
    }

    /**
     * Counts one use, only if the link is still live.
     *
     * <p>A single conditional UPDATE, so two verifications racing for the last use of a {@code max_uses} link cannot
     * both win; the CHECK constraint is the backstop.
     */
    public boolean claimUse(UUID inviteId, Instant now) {
        return jdbc.update("UPDATE socialgraph_invite SET use_count = use_count + 1 WHERE id = ? AND" + LIVE,
                inviteId, Timestamp.from(now)) == 1;
    }

    // ------------------------------------------------------------------ redemptions

    /** @return false when the account already has a redemption; the first link wins */
    public boolean insertPendingRedemption(UUID inviteeId, UUID inviteId, UUID inviterId, Instant now) {
        return jdbc.update("""
                INSERT INTO socialgraph_invite_redemption (invitee_id, invite_id, inviter_id, registered_at)
                VALUES (?, ?, ?, ?) ON CONFLICT (invitee_id) DO NOTHING
                """, inviteeId, inviteId, inviterId, Timestamp.from(now)) == 1;
    }

    public Optional<Redemption> findPendingRedemption(UUID inviteeId) {
        return jdbc.query("""
                SELECT invitee_id, invite_id, inviter_id FROM socialgraph_invite_redemption
                 WHERE invitee_id = ? AND completed_at IS NULL
                """, (rs, i) -> new Redemption(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class),
                rs.getObject(3, UUID.class)), inviteeId).stream().findFirst();
    }

    public void completeRedemption(UUID inviteeId, String followState, Instant now) {
        jdbc.update("UPDATE socialgraph_invite_redemption SET completed_at = ?, follow_state = ? WHERE invitee_id = ?",
                Timestamp.from(now), followState, inviteeId);
    }

    public void deleteRedemption(UUID inviteeId) {
        jdbc.update("DELETE FROM socialgraph_invite_redemption WHERE invitee_id = ?", inviteeId);
    }

    /** The inviter of an account whose redemption completed at or after {@code since}. */
    public Optional<UUID> completedInviterSince(UUID inviteeId, Instant since) {
        return jdbc.queryForList("""
                SELECT inviter_id FROM socialgraph_invite_redemption
                 WHERE invitee_id = ? AND completed_at >= ?
                """, UUID.class, inviteeId, Timestamp.from(since)).stream().findFirst();
    }

    // ------------------------------------------------------------------ plumbing

    private static Row row(ResultSet rs, int i) throws SQLException {
        return new Row(rs.getObject("id", UUID.class), rs.getObject("inviter_id", UUID.class),
                (Integer) rs.getObject("max_uses"), rs.getInt("use_count"), instant(rs, "expires_at"),
                instant(rs, "revoked_at"), instant(rs, "created_at"));
    }

    private static Instant instant(ResultSet rs, String column) throws SQLException {
        Timestamp value = rs.getTimestamp(column);
        return value == null ? null : value.toInstant();
    }

    private static Timestamp ts(Instant value) {
        return value == null ? null : Timestamp.from(value);
    }

    public record Row(UUID id, UUID inviterId, Integer maxUses, int useCount, Instant expiresAt, Instant revokedAt,
                      Instant createdAt) {
    }

    public record Redemption(UUID inviteeId, UUID inviteId, UUID inviterId) {
    }
}
