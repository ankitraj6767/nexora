package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.OAuthProvider;
import com.nexora.platform.id.Uuid7;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * The single-use nonces in {@code auth_oauth_authorization} (V1027).
 *
 * <p>JDBC rather than JPA because the one operation that matters — consume — has to be a single conditional
 * {@code UPDATE ... RETURNING}. Two concurrent redemptions of the same nonce must not both succeed, and a
 * read-then-write through an entity would let them. It commits in its own transaction, so a request that fails
 * after the spend cannot roll the nonce back into circulation.
 */
@Repository
public class OAuthAuthorizationStore {

    public enum Purpose { SIGN_IN, LINK }

    private final JdbcTemplate jdbc;

    public OAuthAuthorizationStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void create(byte[] nonceHash, OAuthProvider provider, Purpose purpose, UUID userId, Instant now,
                       Instant expiresAt) {
        jdbc.update("""
                INSERT INTO auth_oauth_authorization (id, nonce_hash, provider, purpose, user_id, created_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """, Uuid7.generate(), nonceHash, provider.name(), purpose.name(), userId,
                Timestamp.from(now), Timestamp.from(expiresAt));
    }

    /**
     * Spends a nonce.
     *
     * @return the account a LINK nonce is bound to (empty-but-present for SIGN_IN), or {@link Optional#empty()}
     *         when there is no open nonce of that provider and purpose — never issued, already spent, or expired
     */
    @org.springframework.transaction.annotation.Transactional(
            propagation = org.springframework.transaction.annotation.Propagation.REQUIRES_NEW)
    public Optional<Optional<UUID>> consume(byte[] nonceHash, OAuthProvider provider, Purpose purpose, Instant now) {
        return jdbc.query("""
                        UPDATE auth_oauth_authorization
                           SET consumed_at = ?
                         WHERE nonce_hash = ? AND provider = ? AND purpose = ?
                           AND consumed_at IS NULL AND expires_at > ?
                     RETURNING user_id
                        """,
                (rs, row) -> Optional.ofNullable(rs.getObject("user_id", UUID.class)),
                Timestamp.from(now), nonceHash, provider.name(), purpose.name(), Timestamp.from(now))
                .stream().findFirst();
    }

    public int purgeExpiredBefore(Instant before) {
        return jdbc.update("DELETE FROM auth_oauth_authorization WHERE expires_at < ?", Timestamp.from(before));
    }
}
