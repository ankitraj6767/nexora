package com.nexora.auth.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * JDBC access to {@code auth_device_challenge} and the trust columns of {@code auth_device}.
 *
 * <p>The attempt charge and the burn run in their own transactions, for the reason {@code AttemptLedger} gives for
 * the MFA ticket: a wrong code throws, the request transaction rolls back, and an attempt counter written inside it
 * would roll back too — which would make the attempt cap decorative.
 */
@Component
public class DeviceChallengeStore {

    private final JdbcTemplate jdbc;

    public DeviceChallengeStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(Challenge c) {
        jdbc.update("""
                INSERT INTO auth_device_challenge
                    (id, user_id, ticket_hash, code_hash, channel, first_factor, reason, device_id_hash, platform,
                     app_version, ip_address, user_agent, attempts, max_attempts, resends, created_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)
                """, c.id(), c.userId(), c.ticketHash(), c.codeHash(), c.channel(), c.firstFactor(), c.reason(),
                c.deviceIdHash(), c.platform(), c.appVersion(), c.ipAddress(), c.userAgent(), (short) c.maxAttempts(),
                Timestamp.from(c.createdAt()), Timestamp.from(c.expiresAt()));
    }

    /** Closes every open challenge for the account, so only the newest ticket can be redeemed. */
    public int supersede(UUID userId, Instant now) {
        return jdbc.update("""
                UPDATE auth_device_challenge SET consumed_at = ?
                 WHERE user_id = ? AND consumed_at IS NULL
                """, Timestamp.from(now), userId);
    }

    public Optional<Challenge> findByTicketHash(byte[] ticketHash) {
        return jdbc.query("""
                SELECT id, user_id, ticket_hash, code_hash, channel, first_factor, reason, device_id_hash, platform,
                       app_version, ip_address, user_agent, attempts, max_attempts, resends, created_at, expires_at,
                       consumed_at
                  FROM auth_device_challenge WHERE ticket_hash = ?
                """, (rs, i) -> new Challenge(
                rs.getObject("id", UUID.class), rs.getObject("user_id", UUID.class), rs.getBytes("ticket_hash"),
                rs.getBytes("code_hash"), rs.getString("channel"), rs.getString("first_factor"),
                rs.getString("reason"), rs.getBytes("device_id_hash"), rs.getString("platform"),
                rs.getString("app_version"), rs.getString("ip_address"), rs.getString("user_agent"),
                rs.getInt("attempts"), rs.getInt("max_attempts"), rs.getInt("resends"),
                rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("expires_at").toInstant(),
                rs.getTimestamp("consumed_at") == null ? null : rs.getTimestamp("consumed_at").toInstant()),
                ticketHash).stream().findFirst();
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void chargeAttempt(UUID id) {
        jdbc.update("UPDATE auth_device_challenge SET attempts = attempts + 1 WHERE id = ?", id);
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void burn(UUID id, Instant now) {
        jdbc.update("UPDATE auth_device_challenge SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL",
                Timestamp.from(now), id);
    }

    /** Consumes the challenge in the caller's transaction. False when somebody else consumed it first. */
    public boolean consume(UUID id, Instant now) {
        return jdbc.update("UPDATE auth_device_challenge SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL",
                Timestamp.from(now), id) == 1;
    }

    /** Replaces the code on an open challenge after a resend, and counts the resend. */
    public void replaceCode(UUID id, byte[] codeHash, Instant expiresAt) {
        jdbc.update("""
                UPDATE auth_device_challenge SET code_hash = ?, resends = resends + 1, attempts = 0, expires_at = ?
                 WHERE id = ? AND consumed_at IS NULL
                """, codeHash, Timestamp.from(expiresAt), id);
    }

    // ------------------------------------------------------------------ auth_device

    /** Whether this device has been verified for this account through a new-device challenge. */
    public boolean isTrusted(UUID userId, byte[] deviceIdHash) {
        if (deviceIdHash == null) {
            return false;
        }
        Boolean found = jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM auth_device
                                WHERE user_id = ? AND device_id_hash = ? AND trusted_at IS NOT NULL)
                """, Boolean.class, userId, deviceIdHash);
        return Boolean.TRUE.equals(found);
    }

    /** Records the device as trusted for the account, creating its row if this is its first sign-in. */
    public void trust(UUID id, UUID userId, byte[] deviceIdHash, String platform, String via, Instant now) {
        jdbc.update("""
                INSERT INTO auth_device (id, user_id, device_id_hash, platform, trusted_at, verified_via,
                                         first_seen_at, last_seen_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (user_id, device_id_hash) DO UPDATE
                   SET trusted_at = EXCLUDED.trusted_at, verified_via = EXCLUDED.verified_via,
                       last_seen_at = EXCLUDED.last_seen_at,
                       platform = COALESCE(EXCLUDED.platform, auth_device.platform)
                """, id, userId, deviceIdHash, platform, Timestamp.from(now), via, Timestamp.from(now),
                Timestamp.from(now));
    }

    // ------------------------------------------------------------------ types

    public record Challenge(UUID id, UUID userId, byte[] ticketHash, byte[] codeHash, String channel,
                            String firstFactor, String reason, byte[] deviceIdHash, String platform,
                            String appVersion, String ipAddress, String userAgent, int attempts, int maxAttempts,
                            int resends, Instant createdAt, Instant expiresAt, Instant consumedAt) {

        public boolean isOpen(Instant now) {
            return consumedAt == null && expiresAt.isAfter(now) && attempts < maxAttempts;
        }

        /** Never prints the hashes. */
        @Override
        public String toString() {
            return "Challenge[id=%s, user=%s, channel=%s, attempts=%d/%d]"
                    .formatted(id, userId, channel, attempts, maxAttempts);
        }
    }
}
