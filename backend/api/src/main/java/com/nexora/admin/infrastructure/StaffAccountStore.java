package com.nexora.admin.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * {@code admin_staff_invitation} and {@code admin_staff_disablement} (V1056). Callers own the transaction.
 */
@Repository
public class StaffAccountStore {

    private static final RowMapper<Invitation> INVITATION = (rs, i) -> new Invitation(
            rs.getObject("id", UUID.class),
            rs.getBytes("email_hash"),
            rs.getString("email_hint"),
            rs.getString("role"),
            instant(rs.getTimestamp("grant_expires_at")),
            rs.getObject("invited_by", UUID.class),
            rs.getString("justification"),
            rs.getString("status"),
            instant(rs.getTimestamp("created_at")),
            instant(rs.getTimestamp("expires_at")),
            instant(rs.getTimestamp("accepted_at")),
            rs.getObject("accepted_user_id", UUID.class),
            rs.getObject("approval_id", UUID.class),
            instant(rs.getTimestamp("revoked_at")),
            rs.getObject("revoked_by", UUID.class));

    private static final RowMapper<Disablement> DISABLEMENT = (rs, i) -> new Disablement(
            rs.getObject("id", UUID.class),
            rs.getObject("user_id", UUID.class),
            rs.getObject("disabled_by", UUID.class),
            rs.getString("reason"),
            instant(rs.getTimestamp("disabled_at")),
            rs.getString("revoked_grants"),
            rs.getInt("sessions_revoked"),
            instant(rs.getTimestamp("lifted_at")),
            rs.getObject("lifted_by", UUID.class),
            rs.getString("lift_reason"));

    private final JdbcTemplate jdbc;

    public StaffAccountStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    // ------------------------------------------------------------------ invitations

    public void insertInvitation(UUID id, byte[] emailHash, String emailHint, String role, Instant grantExpiresAt,
                                 byte[] tokenHash, UUID invitedBy, String justification, Instant now,
                                 Instant expiresAt) {
        jdbc.update("""
                        INSERT INTO admin_staff_invitation
                            (id, email_hash, email_hint, role, grant_expires_at, token_hash, invited_by,
                             justification, status, created_at, expires_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)
                        """,
                id, emailHash, emailHint, role, ts(grantExpiresAt), tokenHash, invitedBy, justification, ts(now),
                ts(expiresAt));
    }

    /** The pending invitation for an address and role, whether or not it has lapsed. */
    public Optional<Invitation> pendingFor(byte[] emailHash, String role) {
        return jdbc.query("""
                        SELECT * FROM admin_staff_invitation
                         WHERE email_hash = ? AND role = ? AND status = 'PENDING'
                        """, INVITATION, emailHash, role).stream().findFirst();
    }

    public Optional<Invitation> findByTokenForUpdate(byte[] tokenHash) {
        return jdbc.query("SELECT * FROM admin_staff_invitation WHERE token_hash = ? FOR UPDATE",
                INVITATION, (Object) tokenHash).stream().findFirst();
    }

    public Optional<Invitation> findForUpdate(UUID id) {
        return jdbc.query("SELECT * FROM admin_staff_invitation WHERE id = ? FOR UPDATE", INVITATION, id)
                .stream().findFirst();
    }

    public Optional<Invitation> find(UUID id) {
        return jdbc.query("SELECT * FROM admin_staff_invitation WHERE id = ?", INVITATION, id).stream().findFirst();
    }

    public void markAccepted(UUID id, UUID userId, UUID approvalId, Instant now) {
        jdbc.update("""
                UPDATE admin_staff_invitation
                   SET status = 'ACCEPTED', accepted_at = ?, accepted_user_id = ?, approval_id = ?
                 WHERE id = ? AND status = 'PENDING'
                """, ts(now), userId, approvalId, id);
    }

    public void markRevoked(UUID id, UUID revokedBy, Instant now) {
        jdbc.update("""
                UPDATE admin_staff_invitation
                   SET status = 'REVOKED', revoked_at = ?, revoked_by = ?
                 WHERE id = ? AND status = 'PENDING'
                """, ts(now), revokedBy, id);
    }

    /** Newest first; {@code status} null for all. */
    public List<Invitation> listInvitations(String status, int limit) {
        if (status == null) {
            return jdbc.query("SELECT * FROM admin_staff_invitation ORDER BY created_at DESC, id DESC LIMIT ?",
                    INVITATION, limit);
        }
        return jdbc.query("""
                SELECT * FROM admin_staff_invitation WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT ?
                """, INVITATION, status, limit);
    }

    // ------------------------------------------------------------------ disablement

    public void insertDisablement(UUID id, UUID userId, UUID disabledBy, String reason, Instant now,
                                  String revokedGrantsJson, int sessionsRevoked) {
        jdbc.update("""
                        INSERT INTO admin_staff_disablement
                            (id, user_id, disabled_by, reason, disabled_at, revoked_grants, sessions_revoked)
                        VALUES (?, ?, ?, ?, ?, ?::jsonb, ?)
                        """,
                id, userId, disabledBy, reason, ts(now), revokedGrantsJson, sessionsRevoked);
    }

    public Optional<Disablement> openDisablementForUpdate(UUID userId) {
        return jdbc.query("""
                SELECT * FROM admin_staff_disablement WHERE user_id = ? AND lifted_at IS NULL FOR UPDATE
                """, DISABLEMENT, userId).stream().findFirst();
    }

    public Optional<Disablement> openDisablement(UUID userId) {
        return jdbc.query("SELECT * FROM admin_staff_disablement WHERE user_id = ? AND lifted_at IS NULL",
                DISABLEMENT, userId).stream().findFirst();
    }

    public void lift(UUID id, UUID liftedBy, String reason, Instant now) {
        jdbc.update("""
                UPDATE admin_staff_disablement SET lifted_at = ?, lifted_by = ?, lift_reason = ?
                 WHERE id = ? AND lifted_at IS NULL
                """, ts(now), liftedBy, reason, id);
    }

    // ------------------------------------------------------------------ helpers

    private static Timestamp ts(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }

    private static Instant instant(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant();
    }

    public record Invitation(UUID id, byte[] emailHash, String emailHint, String role, Instant grantExpiresAt,
                             UUID invitedBy, String justification, String status, Instant createdAt,
                             Instant expiresAt, Instant acceptedAt, UUID acceptedUserId, UUID approvalId,
                             Instant revokedAt, UUID revokedBy) {
    }

    /** @param revokedGrantsJson {@code [{"role": ..., "expiresAt": ..., "justification": ...}]} */
    public record Disablement(UUID id, UUID userId, UUID disabledBy, String reason, Instant disabledAt,
                              String revokedGrantsJson, int sessionsRevoked, Instant liftedAt, UUID liftedBy,
                              String liftReason) {
    }
}
