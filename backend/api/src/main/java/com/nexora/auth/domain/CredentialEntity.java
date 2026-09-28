package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * The password hash for an account.
 *
 * <p>A separate table from {@code identity_user} on purpose. {@code identity_user} is read on almost
 * every request; this row is read on login and on a credential change and nothing else. Keeping them
 * apart means the hot table never has a password hash on the same page, and an accidental
 * {@code SELECT *} on the account table cannot leak one.
 *
 * <h2>Why the Argon2 parameters are stored per row</h2>
 * Cost parameters are re-tuned as hardware improves. Storing the {@code m}/{@code t}/{@code p} that
 * produced <em>this</em> hash makes raising them a rehash-on-next-successful-login rather than a
 * migration — which matters because you cannot rehash a password you do not have the plaintext of, so
 * the only opportunity is the moment the user types it.
 */
@Entity
@Table(name = "auth_credential")
public class CredentialEntity {

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "password_hash", nullable = false, length = 255)
    private String passwordHash;

    @Column(name = "algorithm", nullable = false, length = 32)
    private String algorithm = "ARGON2ID";

    /**
     * JSON: {@code {"m":19456,"t":2,"p":1}}. Compared against the current target on each login.
     *
     * <p>Held as a {@code String} rather than a mapped object because nothing queries inside it — it is
     * compared for equality against the current parameter set and otherwise opaque. {@code jsonb} is
     * still the column type so that a future "how many accounts are on old parameters" query can use
     * operators rather than string matching.
     */
    @Column(name = "params", nullable = false, columnDefinition = "jsonb")
    @org.hibernate.annotations.JdbcTypeCode(org.hibernate.type.SqlTypes.JSON)
    private String params;

    /**
     * When this password was last checked against a breach corpus.
     *
     * <p>Null means never checked. A configured breach-check provider is required for this to become
     * non-null; with no provider configured the column stays null and the check is honestly absent
     * rather than silently assumed.
     */
    @Column(name = "breach_checked_at")
    private Instant breachCheckedAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    protected CredentialEntity() {
        // JPA
    }

    public CredentialEntity(UUID userId, String passwordHash, String params, Instant now) {
        this.userId = userId;
        this.passwordHash = passwordHash;
        this.params = params;
        this.updatedAt = now;
    }

    /** Replaces the hash. Used by a password change, a reset, and a cost-parameter rehash. */
    public void replaceHash(String newHash, String newParams, Instant now) {
        this.passwordHash = newHash;
        this.params = newParams;
        this.updatedAt = now;
    }

    /** When the current hash's password was checked against the breach corpus; null clears it. */
    public void markBreachChecked(Instant now) {
        this.breachCheckedAt = now;
    }

    /** True when the stored hash was produced with different parameters than the current target. */
    public boolean needsRehash(String currentParams) {
        return !currentParams.equals(params);
    }

    public UUID getUserId() {
        return userId;
    }

    public String getPasswordHash() {
        return passwordHash;
    }

    public String getAlgorithm() {
        return algorithm;
    }

    public String getParams() {
        return params;
    }

    public Instant getBreachCheckedAt() {
        return breachCheckedAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    /** Never prints the hash. */
    @Override
    public String toString() {
        return "CredentialEntity[userId=%s, algorithm=%s]".formatted(userId, algorithm);
    }
}
