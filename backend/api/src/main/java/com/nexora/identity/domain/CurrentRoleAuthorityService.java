package com.nexora.identity.domain;

import com.nexora.identity.api.CurrentRoleAuthority;
import com.nexora.platform.security.Role;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;

/** Authoritative role proof from identity's own rows. No role mutation or principal cache change. */
@Service
public class CurrentRoleAuthorityService implements CurrentRoleAuthority {
    private final JdbcTemplate jdbc;
    private final Clock clock;

    public CurrentRoleAuthorityService(JdbcTemplate jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean hasCurrentRole(UUID userId, Role role) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (
                    SELECT 1 FROM identity_user u JOIN identity_user_role r ON r.user_id=u.id
                     WHERE u.id=? AND u.state='ACTIVE' AND r.role=?
                       AND (r.expires_at IS NULL OR r.expires_at>?)
                )
                """, Boolean.class, userId, role.name(), Timestamp.from(clock.instant())));
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean lockCurrentActiveAccount(UUID userId) {
        return lockActiveAccount(userId);
    }

    private boolean lockActiveAccount(UUID userId) {
        // State transitions and account deletion serialize with the account row. NO KEY UPDATE
        // is compatible with the FK key-share obtained by legitimate role grant insertions.
        return jdbc.query("""
                SELECT state FROM identity_user WHERE id=? FOR NO KEY UPDATE
                """, (rs, row) -> "ACTIVE".equals(rs.getString(1)), userId).stream().findFirst().orElse(false);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean lockCurrentRole(UUID userId, Role role) {
        if (!lockActiveAccount(userId)) {
            return false;
        }
        // Re-grant/revocation writes conflict with this exact row lock until the caller commits.
        // Check expiry after obtaining it, not against an older instant captured before waiting.
        return jdbc.query("""
                SELECT expires_at FROM identity_user_role WHERE user_id=? AND role=? FOR SHARE
                """, (rs, row) -> new Grant(rs.getTimestamp(1) == null ? null : rs.getTimestamp(1).toInstant()),
                userId, role.name()).stream().findFirst()
                .map(grant -> grant.expiresAt() == null || grant.expiresAt().isAfter(clock.instant()))
                .orElse(false);
    }

    private record Grant(Instant expiresAt) {}
}
