package com.nexora.pages.domain;

import com.nexora.pages.api.PageRole;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/** One account's role on one page. */
@Entity
@Table(name = "pages_role")
@IdClass(PageRoleEntity.Key.class)
public class PageRoleEntity {

    @Id
    @Column(name = "page_id", nullable = false, updatable = false)
    private UUID pageId;

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "role", nullable = false, length = 16)
    private String role;

    /**
     * Who granted it, or null for the page's creator.
     *
     * <p>Kept because "how did this person become an admin" is the first question after an unexpected change,
     * and a roster that cannot answer it is a roster nobody can audit. Not a foreign key: the granter is an
     * account, which lives in another module's table.
     */
    @Column(name = "granted_by", updatable = false)
    private UUID grantedBy;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected PageRoleEntity() {
        // JPA
    }

    public static PageRoleEntity of(UUID pageId, UUID userId, PageRole role, UUID grantedBy,
                                    Instant now) {
        PageRoleEntity entity = new PageRoleEntity();
        entity.pageId = pageId;
        entity.userId = userId;
        entity.role = role.name();
        entity.grantedBy = grantedBy;
        entity.createdAt = now;
        return entity;
    }

    /** The creator's row: {@code ADMIN}, granted by nobody. */
    public static PageRoleEntity founder(UUID pageId, UUID userId, Instant now) {
        return of(pageId, userId, PageRole.ADMIN, null, now);
    }

    public void assignRole(PageRole role) {
        this.role = role.name();
    }

    public UUID getPageId() {
        return pageId;
    }

    public UUID getUserId() {
        return userId;
    }

    public PageRole getRole() {
        return PageRole.valueOf(role);
    }

    public UUID getGrantedBy() {
        return grantedBy;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Composite key. */
    public static class Key implements Serializable {

        private UUID pageId;
        private UUID userId;

        public Key() {
        }

        public Key(UUID pageId, UUID userId) {
            this.pageId = pageId;
            this.userId = userId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(pageId, key.pageId) && Objects.equals(userId, key.userId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(pageId, userId);
        }
    }
}
