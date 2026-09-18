package com.nexora.identity.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One attempt to move an account's primary contact.
 *
 * <h2>Rows are written on request, not on success</h2>
 * An attempt that is never confirmed is the interesting one: somebody tried to move the address on an account
 * and either could not read the code or gave up. Recording only completions would discard exactly the events
 * worth investigating after a takeover.
 *
 * <h2>Addresses are peppered hashes</h2>
 * Storing plaintext would make this a permanent, growing index of every address every account has ever used —
 * and one the deletion saga would have to reach, unlike any existing table. The hash uses the same construction
 * as {@code identity_email.lookup_hash}, so support can still confirm "was it <em>this</em> address" by hashing
 * a candidate. They cannot enumerate, which is the capability that was never needed.
 */
@Entity
@Table(name = "identity_contact_change")
public class ContactChangeEntity {

    /** Mirrors the channel check constraint. {@code PHONE} is unreachable until a phone entity exists. */
    public enum Channel {
        EMAIL, PHONE
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "channel", nullable = false, length = 16, updatable = false)
    private String channel;

    /**
     * The address being moved away from, or null while the request is outstanding.
     *
     * <p>Filled in at completion rather than at request time, deliberately: between the two the account's
     * primary address may itself have changed (a support intervention, or a second concurrent request), and
     * recording the one that was actually replaced is the fact that matters.
     */
    @Column(name = "previous_lookup_hash")
    private byte[] previousLookupHash;

    @Column(name = "new_lookup_hash", nullable = false, updatable = false)
    private byte[] newLookupHash;

    @Column(name = "requested_at", nullable = false, updatable = false)
    private Instant requestedAt;

    @Column(name = "completed_at")
    private Instant completedAt;

    @Column(name = "request_id", length = 64)
    private String requestId;

    protected ContactChangeEntity() {
        // JPA
    }

    public ContactChangeEntity(UUID id, UUID userId, Channel channel, byte[] newLookupHash,
                               Instant requestedAt) {
        this.id = id;
        this.userId = userId;
        this.channel = channel.name();
        this.newLookupHash = newLookupHash;
        this.requestedAt = requestedAt;
    }

    /**
     * Closes the record.
     *
     * <p>Sets the previous hash and the completion time together, because the {@code CHECK} constraint in
     * {@code V1024} requires a completed row to name what it replaced — a completion with no predecessor would
     * be a first verification, which never comes through this table.
     */
    public void complete(byte[] previousLookupHash, String requestId, Instant at) {
        this.previousLookupHash = previousLookupHash;
        this.requestId = requestId;
        this.completedAt = at;
    }

    public boolean isCompleted() {
        return completedAt != null;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public Channel getChannel() {
        return Channel.valueOf(channel);
    }

    public byte[] getPreviousLookupHash() {
        return previousLookupHash;
    }

    public byte[] getNewLookupHash() {
        return newLookupHash;
    }

    public Instant getRequestedAt() {
        return requestedAt;
    }

    public Instant getCompletedAt() {
        return completedAt;
    }

    public String getRequestId() {
        return requestId;
    }

    /** Never prints either hash: they are stable pseudonyms for an address. */
    @Override
    public String toString() {
        return "ContactChangeEntity[id=%s, userId=%s, channel=%s, completed=%s]"
                .formatted(id, userId, channel, completedAt != null);
    }
}
