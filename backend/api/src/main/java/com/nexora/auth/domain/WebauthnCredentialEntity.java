package com.nexora.auth.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;

/**
 * One registered passkey or security key.
 *
 * <h2>The public key is stored, and that is the whole point</h2>
 * Unlike a TOTP seed ({@link TotpEntity}, encrypted because verification needs the original) and unlike
 * a password (hashed, because verification needs only a comparison), this is a <em>public</em> key. A
 * database read yields nothing usable: the private half never leaves the authenticator and cannot be
 * extracted from it. That is the property that makes WebAuthn worth the ceremony complexity, and it is
 * why this table has no encryption and needs none.
 *
 * <h2>The signature counter, and why "did not advance" is not a failure</h2>
 * {@code signCount} is the authenticator's own monotonic counter. A counter that goes <b>backwards</b>
 * means two authenticators are answering for one credential — a clone — and that is refused.
 *
 * <p>A counter that stays the same is a different thing entirely and must not be refused. Synced
 * passkeys (iCloud Keychain, Google Password Manager) report {@code 0} forever by design, because a
 * credential that exists on several devices has no single counter to advance. Treating a
 * non-increasing counter as a clone would reject every mainstream passkey on the second use, which is
 * the most likely way an implementation of this table locks people out of their accounts.
 */
@Entity
@Table(name = "auth_webauthn_credential")
public class WebauthnCredentialEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    /**
     * The authenticator's credential id, as raw bytes.
     *
     * <p>Opaque and variable-length (16 bytes for some keys, 1 KB for others). Never decoded, only
     * compared, so it is stored as {@code bytea} rather than base64url text — encoding it would invite
     * a comparison between two different encodings of the same id, which fails in a way that looks
     * like an unregistered key.
     */
    @Column(name = "credential_id", nullable = false, updatable = false)
    private byte[] credentialId;

    @Column(name = "public_key", nullable = false, updatable = false)
    private byte[] publicKey;

    @Column(name = "sign_count", nullable = false)
    private long signCount;

    @Column(name = "transports", columnDefinition = "varchar(16)[]")
    private String[] transports;

    /** The user's own name for this key ("YubiKey", "MacBook Touch ID"). Never validated for meaning. */
    @Column(name = "label", length = 120)
    private String label;

    @Column(name = "backed_up", nullable = false)
    private boolean backedUp;

    @Column(name = "aaguid")
    private UUID aaguid;

    @Column(name = "uv_capable", nullable = false)
    private boolean uvCapable;

    @Column(name = "attestation_type", length = 24)
    private String attestationType;

    @Column(name = "discoverable", nullable = false)
    private boolean discoverable;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "last_used_at")
    private Instant lastUsedAt;

    @Column(name = "last_verified_at")
    private Instant lastVerifiedAt;

    protected WebauthnCredentialEntity() {
        // JPA
    }

    private WebauthnCredentialEntity(UUID id, UUID userId, byte[] credentialId, byte[] publicKey,
                                     long signCount, String[] transports, String label,
                                     boolean backedUp, UUID aaguid, boolean uvCapable,
                                     String attestationType, boolean discoverable, Instant now) {
        this.id = id;
        this.userId = userId;
        this.credentialId = credentialId.clone();
        this.publicKey = publicKey.clone();
        this.signCount = signCount;
        this.transports = transports == null ? null : transports.clone();
        this.label = label;
        this.backedUp = backedUp;
        this.aaguid = aaguid;
        this.uvCapable = uvCapable;
        this.attestationType = attestationType;
        this.discoverable = discoverable;
        this.createdAt = now;
    }

    public static WebauthnCredentialEntity register(UUID id,
                                                    UUID userId,
                                                    byte[] credentialId,
                                                    byte[] publicKey,
                                                    long signCount,
                                                    List<String> transports,
                                                    String label,
                                                    boolean backedUp,
                                                    UUID aaguid,
                                                    boolean uvCapable,
                                                    String attestationType,
                                                    boolean discoverable,
                                                    Instant now) {
        return new WebauthnCredentialEntity(id, userId, credentialId, publicKey, signCount,
                transports == null || transports.isEmpty() ? null : transports.toArray(new String[0]),
                label, backedUp, aaguid, uvCapable, attestationType, discoverable, now);
    }

    /**
     * Whether the presented counter indicates a cloned authenticator.
     *
     * <p>{@code presented < stored} is the only refusal. See the class comment for why equality is
     * explicitly allowed, and note that both being {@code 0} is the normal case for a synced passkey
     * rather than an edge case.
     */
    public boolean indicatesClone(long presentedSignCount) {
        return presentedSignCount < signCount;
    }

    /** Records a successful assertion. */
    public void recordVerifiedUse(long presentedSignCount, Instant now) {
        // Never moved backwards, even though indicatesClone() has already refused that case: this
        // method is also reached on the equal-counter path, and max() means a future caller cannot
        // reintroduce a regression by reordering the two calls.
        this.signCount = Math.max(this.signCount, presentedSignCount);
        this.lastUsedAt = now;
        this.lastVerifiedAt = now;
    }

    /**
     * Records an attempt that did not verify.
     *
     * <p>Touches {@code lastUsedAt} and deliberately not {@code lastVerifiedAt}, so "when did this key
     * last actually work" stays answerable separately from "when was it last presented". A single
     * timestamp for both makes a failing authenticator look healthy on the account-security screen.
     */
    public void recordAttempt(Instant now) {
        this.lastUsedAt = now;
    }

    public void relabel(String newLabel) {
        this.label = newLabel;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public byte[] getCredentialId() {
        return credentialId.clone();
    }

    public byte[] getPublicKey() {
        return publicKey.clone();
    }

    public long getSignCount() {
        return signCount;
    }

    public List<String> getTransports() {
        return transports == null ? List.of() : List.of(transports);
    }

    public String getLabel() {
        return label;
    }

    public boolean isBackedUp() {
        return backedUp;
    }

    public UUID getAaguid() {
        return aaguid;
    }

    public boolean isUvCapable() {
        return uvCapable;
    }

    public String getAttestationType() {
        return attestationType;
    }

    public boolean isDiscoverable() {
        return discoverable;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getLastUsedAt() {
        return lastUsedAt;
    }

    public Instant getLastVerifiedAt() {
        return lastVerifiedAt;
    }

    /** Never prints the key or the credential id. */
    @Override
    public String toString() {
        return "WebauthnCredentialEntity[id=%s, userId=%s, signCount=%d, transports=%s]"
                .formatted(id, userId, signCount, Arrays.toString(transports));
    }
}
