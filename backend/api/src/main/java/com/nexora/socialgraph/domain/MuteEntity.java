package com.nexora.socialgraph.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A mute: either an account or a keyword, never both.
 *
 * <p>Mute shapes <b>distribution only</b>. A muted account's content stays reachable by direct
 * navigation, and that is precisely the difference between mute and block. Confusing the two produces
 * either a block that leaks or a mute that surprises the person who set it.
 *
 * <p>Muting is also strictly the muter's own business: it never affects what the muted account can see or
 * do, and it is invisible to them.
 */
@Entity
@Table(name = "socialgraph_mute")
public class MuteEntity {

    /** Where the mute applies. {@code ALL} covers feed and notifications. */
    public enum Scope {
        ALL, FEED, NOTIFICATIONS
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "muter_id", nullable = false, updatable = false)
    private UUID muterId;

    /** Null for a keyword mute. The database enforces exactly one of the two. */
    @Column(name = "muted_id", updatable = false)
    private UUID mutedId;

    @Column(name = "keyword", length = 80, updatable = false)
    private String keyword;

    @Column(name = "scope", nullable = false, length = 16)
    private String scope = Scope.ALL.name();

    /** Null means indefinite. A timed mute is how "mute for 30 days" is honoured without a job. */
    @Column(name = "expires_at")
    private Instant expiresAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected MuteEntity() {
        // JPA
    }

    private MuteEntity(UUID id, UUID muterId, UUID mutedId, String keyword, Scope scope,
                       Instant expiresAt, Instant createdAt) {
        this.id = id;
        this.muterId = muterId;
        this.mutedId = mutedId;
        this.keyword = keyword;
        this.scope = scope.name();
        this.expiresAt = expiresAt;
        this.createdAt = createdAt;
    }

    public static MuteEntity ofUser(UUID id, UUID muterId, UUID mutedId, Scope scope,
                                    Instant expiresAt, Instant createdAt) {
        return new MuteEntity(id, muterId, mutedId, null, scope, expiresAt, createdAt);
    }

    public static MuteEntity ofKeyword(UUID id, UUID muterId, String keyword, Scope scope,
                                       Instant expiresAt, Instant createdAt) {
        return new MuteEntity(id, muterId, null, keyword, scope, expiresAt, createdAt);
    }

    public boolean isActive(Instant now) {
        return expiresAt == null || expiresAt.isAfter(now);
    }

    public UUID getId() {
        return id;
    }

    public UUID getMuterId() {
        return muterId;
    }

    public UUID getMutedId() {
        return mutedId;
    }

    public String getKeyword() {
        return keyword;
    }

    public String getScope() {
        return scope;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
