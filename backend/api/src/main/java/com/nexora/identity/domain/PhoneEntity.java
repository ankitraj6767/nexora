package com.nexora.identity.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A phone number belonging to an account ({@code identity_phone}, V1002).
 *
 * <p>Rows are only ever written already verified. The table allows unverified rows — the schema was written for a
 * signup-by-phone flow — but a number is added here only after its code has been redeemed, so the pending state
 * lives in {@code auth_otp_challenge} and an unconfirmed number never reaches this table. That also means the
 * unverified-row reaper has nothing of ours to reap.
 *
 * <p>{@code normalized} equals {@code e164}: E.164 is already the canonical form. {@code lookupHash} is the peppered
 * HMAC used for every lookup that is not the account's own, with the same construction as
 * {@code identity_email.lookup_hash}.
 */
@Entity
@Table(name = "identity_phone")
public class PhoneEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "e164", nullable = false, length = 20)
    private String e164;

    @Column(name = "normalized", nullable = false, length = 20)
    private String normalized;

    @Column(name = "lookup_hash", nullable = false)
    private byte[] lookupHash;

    @Column(name = "country_code", length = 2)
    private String countryCode;

    @Column(name = "is_primary", nullable = false)
    private boolean primary = true;

    @Column(name = "verified_at")
    private Instant verifiedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected PhoneEntity() {
        // JPA
    }

    public static PhoneEntity verified(UUID id, UUID userId, String e164, byte[] lookupHash, Instant now) {
        PhoneEntity phone = new PhoneEntity();
        phone.id = id;
        phone.userId = userId;
        phone.e164 = e164;
        phone.normalized = e164;
        phone.lookupHash = lookupHash;
        phone.primary = true;
        phone.verifiedAt = now;
        phone.createdAt = now;
        return phone;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getE164() {
        return e164;
    }

    public byte[] getLookupHash() {
        return lookupHash;
    }

    public boolean isVerified() {
        return verifiedAt != null;
    }

    public Instant getVerifiedAt() {
        return verifiedAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the number. */
    @Override
    public String toString() {
        return "PhoneEntity[id=%s, userId=%s, verified=%s]".formatted(id, userId, isVerified());
    }
}
