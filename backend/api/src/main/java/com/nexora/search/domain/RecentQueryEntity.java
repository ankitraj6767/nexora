package com.nexora.search.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * One of a person's recent searches.
 *
 * <h2>Why the query text is stored here and hashed in the query log</h2>
 * These look contradictory and are not. This row exists to be shown back to the person who typed it — a
 * recent-search list is useless without the words — so it holds plaintext, is scoped to one user, and is
 * deletable by them. {@code search_query_log} exists for aggregate analysis of zero-result queries, is not
 * scoped to anybody, and therefore holds a hash and a length. The distinction is who the data is for.
 *
 * <p>The primary key is {@code (user_id, query)}, so searching the same term twice updates the timestamp
 * rather than adding a row. That is what makes a recent-search list read like a history instead of a log.
 */
@Entity
@Table(name = "search_recent_query")
@IdClass(RecentQueryEntity.Key.class)
public class RecentQueryEntity {

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Id
    @Column(name = "query", nullable = false, length = 200, updatable = false)
    private String query;

    @Column(name = "searched_at", nullable = false)
    private Instant searchedAt;

    protected RecentQueryEntity() {
        // JPA
    }

    public RecentQueryEntity(UUID userId, String query, Instant searchedAt) {
        this.userId = userId;
        this.query = query;
        this.searchedAt = searchedAt;
    }

    public void touch(Instant now) {
        this.searchedAt = now;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getQuery() {
        return query;
    }

    public Instant getSearchedAt() {
        return searchedAt;
    }

    /** Never prints the query: it is the user's own words and this can reach a log line. */
    @Override
    public String toString() {
        return "RecentQueryEntity[userId=%s, length=%d]"
                .formatted(userId, query == null ? 0 : query.length());
    }

    /** Composite key. Must be a separate type with value semantics for {@code @IdClass}. */
    public static class Key implements Serializable {

        private UUID userId;
        private String query;

        public Key() {
        }

        public Key(UUID userId, String query) {
            this.userId = userId;
            this.query = query;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key that)) {
                return false;
            }
            return Objects.equals(userId, that.userId) && Objects.equals(query, that.query);
        }

        @Override
        public int hashCode() {
            return Objects.hash(userId, query);
        }
    }
}
