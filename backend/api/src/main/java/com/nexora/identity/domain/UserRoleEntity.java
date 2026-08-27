package com.nexora.identity.domain;

import com.nexora.platform.security.Role;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A role held by an account. The authorization source of truth.
 *
 * <p>Read on every request by {@code PrincipalLoaderImpl}. Nothing about a role ever travels in a
 * token, which is what makes a revocation take effect within the principal cache TTL (30 seconds)
 * rather than whenever a token happens to expire ({@code adr/0007}).
 *
 * <p>{@code expiresAt} exists so an elevation can be time-boxed. A temporary grant that relies on
 * somebody remembering to revoke it is a permanent grant.
 */
@Entity
@Table(name = "identity_user_role")
public class UserRoleEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Enumerated(EnumType.STRING)
    @Column(name = "role", nullable = false, length = 32, updatable = false)
    private Role role;

    @Column(name = "granted_by")
    private UUID grantedBy;

    @Column(name = "granted_at", nullable = false)
    private Instant grantedAt;

    @Column(name = "expires_at")
    private Instant expiresAt;

    @Column(name = "justification", length = 500)
    private String justification;

    protected UserRoleEntity() {
        // JPA
    }

    public UserRoleEntity(UUID id,
                          UUID userId,
                          Role role,
                          UUID grantedBy,
                          Instant grantedAt,
                          Instant expiresAt,
                          String justification) {
        this.id = id;
        this.userId = userId;
        this.role = role;
        this.grantedBy = grantedBy;
        this.grantedAt = grantedAt;
        this.expiresAt = expiresAt;
        this.justification = justification;
    }

    /** The default grant every account receives at registration. */
    public static UserRoleEntity defaultUserRole(UUID id, UUID userId, Instant now) {
        return new UserRoleEntity(id, userId, Role.USER, null, now, null, null);
    }

    public boolean isActive(Instant now) {
        return expiresAt == null || expiresAt.isAfter(now);
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public Role getRole() {
        return role;
    }

    public UUID getGrantedBy() {
        return grantedBy;
    }

    public Instant getGrantedAt() {
        return grantedAt;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public String getJustification() {
        return justification;
    }
}
