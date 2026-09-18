package com.nexora.identity.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.Locale;
import java.util.UUID;

/**
 * An email address belonging to an account.
 *
 * <h2>Three columns for one address, on purpose</h2>
 * <ul>
 *   <li>{@code address} — exactly what the user typed, so a confirmation email is addressed the way
 *       they expect to see it.</li>
 *   <li>{@code normalized} — folded for uniqueness. Two people cannot both verify the same mailbox.</li>
 *   <li>{@code lookupHash} — {@code sha256(normalized ‖ pepper)}. This is the <b>only</b> column
 *       contact discovery queries. A caller submits hashes, never addresses, and without the pepper the
 *       table cannot be turned back into an address book ({@code THREAT_MODEL.md} T-16).</li>
 * </ul>
 *
 * <p>Uniqueness applies only to <em>verified</em> addresses. During signup two people may genuinely
 * typo the same address; only one can prove they own it, and refusing the second at signup would leak
 * that the first exists.
 */
@Entity
@Table(name = "identity_email")
public class EmailEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "address", nullable = false, length = 320)
    private String address;

    @Column(name = "normalized", nullable = false, length = 320)
    private String normalized;

    @Column(name = "lookup_hash", nullable = false)
    private byte[] lookupHash;

    @Column(name = "is_primary", nullable = false)
    private boolean primary = true;

    @Column(name = "verified_at")
    private Instant verifiedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected EmailEntity() {
        // JPA
    }

    public EmailEntity(UUID id, UUID userId, String address, String normalized,
                       byte[] lookupHash, boolean primary, Instant createdAt) {
        this.id = id;
        this.userId = userId;
        this.address = address;
        this.normalized = normalized;
        this.lookupHash = lookupHash;
        this.primary = primary;
        this.createdAt = createdAt;
    }

    /**
     * Folds an address for uniqueness comparison.
     *
     * <p>Lower-cases the whole value, and for Gmail-family domains additionally strips dots and any
     * {@code +tag} suffix — because {@code p.r.i.y.a+news@gmail.com} and {@code priya@gmail.com} are
     * the same mailbox, and treating them as different is a free multiplier for anyone creating bulk
     * accounts ({@code THREAT_MODEL.md} T-14).
     *
     * <p>The folding is applied only to domains where it is <em>known</em> to be correct. Applying it
     * universally would merge genuinely distinct mailboxes on providers that treat dots as
     * significant, which would lock real people out of their own accounts.
     */
    public static String normalise(String rawAddress) {
        if (rawAddress == null) {
            return null;
        }
        String trimmed = rawAddress.trim().toLowerCase(Locale.ROOT);
        int at = trimmed.lastIndexOf('@');
        if (at <= 0 || at == trimmed.length() - 1) {
            return trimmed;
        }

        String local = trimmed.substring(0, at);
        String domain = trimmed.substring(at + 1);

        boolean foldsDotsAndTags = domain.equals("gmail.com")
                || domain.equals("googlemail.com");

        if (foldsDotsAndTags) {
            local = local.replace(".", "");
            int plus = local.indexOf('+');
            if (plus > 0) {
                local = local.substring(0, plus);
            }
        } else {
            // The +tag convention is near-universal even where dot-folding is not.
            int plus = local.indexOf('+');
            if (plus > 0) {
                local = local.substring(0, plus);
            }
        }

        return local + "@" + domain;
    }

    public static String domainOf(String rawAddress) {
        String normalised = normalise(rawAddress);
        if (normalised == null) {
            return null;
        }
        int at = normalised.lastIndexOf('@');
        return at > 0 ? normalised.substring(at + 1) : null;
    }

    public void markVerified(Instant now) {
        this.verifiedAt = now;
    }

    /**
     * Steps this address down from primary.
     *
     * <p>Added for the contact-change flow, which needs the old address to stop being primary in the same
     * transaction as the new one becoming it. There is deliberately no {@code promote()}: a new primary is
     * created as primary by the constructor, and a method that could promote an <em>unverified</em> row would
     * make an account's primary address one whose owner has not been proven.
     */
    public void demoteFromPrimary() {
        this.primary = false;
    }

    public boolean isVerified() {
        return verifiedAt != null;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getAddress() {
        return address;
    }

    public String getNormalized() {
        return normalized;
    }

    public byte[] getLookupHash() {
        return lookupHash;
    }

    public boolean isPrimary() {
        return primary;
    }

    public Instant getVerifiedAt() {
        return verifiedAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the address. This object reaches log context. */
    @Override
    public String toString() {
        return "EmailEntity[id=%s, userId=%s, verified=%s]".formatted(id, userId, isVerified());
    }
}
