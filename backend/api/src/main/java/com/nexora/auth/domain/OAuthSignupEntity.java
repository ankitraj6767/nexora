package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A verified provider identity waiting for the person to choose a handle and give a birth date (V1027).
 * Redeemed once, by the sha256 of its ticket.
 */
@Entity
@Table(name = "auth_oauth_signup")
public class OAuthSignupEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "ticket_hash", nullable = false, updatable = false)
    private byte[] ticketHash;

    @Column(name = "provider", nullable = false, length = 16, updatable = false)
    private String provider;

    @Column(name = "subject", nullable = false, length = 255, updatable = false)
    private String subject;

    @Column(name = "email", nullable = false, length = 320, updatable = false)
    private String email;

    @Column(name = "display_name", length = 100, updatable = false)
    private String displayName;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "expires_at", nullable = false, updatable = false)
    private Instant expiresAt;

    @Column(name = "consumed_at")
    private Instant consumedAt;

    protected OAuthSignupEntity() {
        // JPA
    }

    public OAuthSignupEntity(UUID id, byte[] ticketHash, OAuthProvider provider, String subject, String email,
                             String displayName, Instant createdAt, Instant expiresAt) {
        this.id = id;
        this.ticketHash = ticketHash;
        this.provider = provider.name();
        this.subject = subject;
        this.email = email;
        this.displayName = displayName;
        this.createdAt = createdAt;
        this.expiresAt = expiresAt;
    }

    public boolean isOpen(Instant now) {
        return consumedAt == null && expiresAt.isAfter(now);
    }

    public void consume(Instant now) {
        this.consumedAt = now;
    }

    public UUID getId() {
        return id;
    }

    public OAuthProvider getProvider() {
        return OAuthProvider.valueOf(provider);
    }

    public String getSubject() {
        return subject;
    }

    public String getEmail() {
        return email;
    }

    public String getDisplayName() {
        return displayName;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    @Override
    public String toString() {
        return "OAuthSignupEntity[id=%s, provider=%s]".formatted(id, provider);
    }
}
