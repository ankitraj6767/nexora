package com.nexora.reactions.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

/**
 * A configurable reaction type.
 *
 * <p>A table rather than an enum, so adding or retiring a reaction is a row change. {@code isActive} is what
 * makes retirement safe: an inactive type stops being offered but existing reactions of that type keep
 * resolving, so retiring one does not silently delete history or break a count.
 *
 * <p>Neither the label nor the icon is stored here. {@code key} resolves a label from the message bundles
 * and {@code iconKey} resolves an icon from the design tokens, so a reaction is translatable and
 * re-skinnable without a migration — and nothing in the backend hardcodes the word "Like".
 */
@Entity
@Table(name = "reactions_type")
public class ReactionTypeEntity {

    @Id
    @Column(name = "key", nullable = false, updatable = false, length = 24)
    private String key;

    @Column(name = "icon_key", nullable = false, length = 48)
    private String iconKey;

    @Column(name = "sort_order", nullable = false)
    private short sortOrder;

    @Column(name = "is_active", nullable = false)
    private boolean active = true;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected ReactionTypeEntity() {
        // JPA
    }

    public String getKey() {
        return key;
    }

    public String getIconKey() {
        return iconKey;
    }

    public short getSortOrder() {
        return sortOrder;
    }

    public boolean isActive() {
        return active;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
