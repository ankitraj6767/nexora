package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A Google or Apple account connected to a Nexora account ({@code auth_oauth_identity}, V1002).
 *
 * <p>Keyed by the provider's {@code sub}, never by email: an email address can move between Google accounts and
 * Apple's relay addresses can change, while the subject is stable for one person and one app. The email is kept
 * only so the person can recognise which of their Google accounts this is.
 */
@Entity
@Table(name = "auth_oauth_identity")
public class OAuthIdentityEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "provider", nullable = false, length = 16, updatable = false)
    private String provider;

    @Column(name = "subject", nullable = false, length = 255, updatable = false)
    private String subject;

    @Column(name = "email", length = 320)
    private String email;

    @Column(name = "linked_at", nullable = false, updatable = false)
    private Instant linkedAt;

    protected OAuthIdentityEntity() {
        // JPA
    }

    public OAuthIdentityEntity(UUID id, UUID userId, OAuthProvider provider, String subject, String email,
                               Instant linkedAt) {
        this.id = id;
        this.userId = userId;
        this.provider = provider.name();
        this.subject = subject;
        this.email = email;
        this.linkedAt = linkedAt;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public OAuthProvider getProvider() {
        return OAuthProvider.valueOf(provider);
    }

    public String getEmail() {
        return email;
    }

    public Instant getLinkedAt() {
        return linkedAt;
    }

    /** Keeps the recognisable label current; the subject is what identifies the account. */
    public void refreshEmail(String latest) {
        if (latest != null && !latest.isBlank()) {
            this.email = latest;
        }
    }

    @Override
    public String toString() {
        return "OAuthIdentityEntity[id=%s, userId=%s, provider=%s]".formatted(id, userId, provider);
    }
}
