package com.nexora.identity.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

/**
 * A handle nobody may register.
 *
 * <p>A table rather than a code constant so that reserving a name mid-incident — say an impersonation
 * campaign against a brand — is an insert, not a deploy.
 *
 * <p>An availability check reports a reserved handle as simply unavailable, with no distinct reason, so
 * the reserved list cannot be enumerated by probing.
 */
@Entity
@Table(name = "identity_reserved_handle")
public class ReservedHandleEntity {

    @Id
    @Column(name = "handle", nullable = false, updatable = false, length = 24)
    private String handle;

    @Column(name = "reason", nullable = false, length = 200)
    private String reason;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected ReservedHandleEntity() {
        // JPA
    }

    public ReservedHandleEntity(String handle, String reason, Instant createdAt) {
        this.handle = handle;
        this.reason = reason;
        this.createdAt = createdAt;
    }

    public String getHandle() {
        return handle;
    }

    public String getReason() {
        return reason;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
