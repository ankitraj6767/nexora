package com.nexora.profiles.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One link on a profile ({@code profiles_link}, V1003; written since V1074).
 *
 * <p>At most five per account, ordered by {@code sortOrder} from 0. The first is also mirrored into
 * {@code profiles_profile.website_url}, which is what {@code ProfileView.websiteUrl} has always carried — so a client
 * that predates links keeps showing, and editing, the first one. Rows are replaced as a set on every change rather
 * than edited in place: the list is at most five short strings and the order is the point.
 *
 * <p>{@code verified_at} is part of the V1003 schema and nothing sets it yet; it is left null, not faked.
 */
@Entity
@Table(name = "profiles_link")
public class ProfileLinkEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    /** Optional since V1074; null when the owner gave none. */
    @Column(name = "label", length = 60)
    private String label;

    @Column(name = "url", nullable = false, length = 500)
    private String url;

    @Column(name = "sort_order", nullable = false)
    private short sortOrder;

    @Column(name = "verified_at")
    private Instant verifiedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected ProfileLinkEntity() {
        // JPA
    }

    public ProfileLinkEntity(UUID id, UUID userId, String url, String label, int sortOrder, Instant createdAt) {
        this.id = id;
        this.userId = userId;
        this.url = url;
        this.label = label;
        this.sortOrder = (short) sortOrder;
        this.createdAt = createdAt;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getLabel() {
        return label;
    }

    public String getUrl() {
        return url;
    }

    public int getSortOrder() {
        return sortOrder;
    }

    @Override
    public String toString() {
        return "ProfileLinkEntity[id=%s, sortOrder=%d]".formatted(id, sortOrder);
    }
}
