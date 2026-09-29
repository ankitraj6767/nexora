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
 * One searchable thing, denormalised.
 *
 * <h2>Why one table across every entity type</h2>
 * A person typing "photography" wants people, communities and posts in one ranked list. Producing that
 * from five owning tables means a five-way union with five different ranking expressions, which cannot be
 * indexed usefully and cannot be ordered sensibly. One document table makes it a single indexed query.
 *
 * <p>The cost is that this is a <b>projection</b>, and a projection can lag its source. That is handled by
 * being explicit about it rather than by pretending: the index is a candidate generator, and every
 * candidate goes through the real privacy gate before it reaches a response. See {@code SearchService}.
 *
 * <h2>What is deliberately not denormalised here</h2>
 * {@code search_document.audience} is stored because it lets the query exclude most of what a viewer
 * cannot see before the expensive check runs. It is <b>not</b> trusted as the decision — a post whose
 * audience was narrowed a second ago still has the old value here, and treating that as authoritative
 * would make search the one surface where a privacy change does not apply. The column is a pre-filter and
 * is commented as one.
 *
 * <p>{@code visibility_flags} exists in the schema and is left unmapped and unwritten. It is intended for
 * safety labels, and no labels exist in the system yet; writing an empty array into it and calling it
 * maintained would make a future reader think the filter was in force.
 */
@Entity
@Table(name = "search_document")
@IdClass(SearchDocumentEntity.Key.class)
public class SearchDocumentEntity {

    public enum EntityType {
        USER, POST, COMMUNITY, PAGE, EVENT, HASHTAG, SHORT_VIDEO
    }

    @Id
    @Column(name = "entity_type", nullable = false, length = 24, updatable = false)
    private String entityType;

    @Id
    @Column(name = "entity_id", nullable = false, updatable = false)
    private UUID entityId;

    /**
     * Who this document is about or belongs to.
     *
     * <p>For a {@code USER} document it is the user; for a {@code POST} it is the author. Having one column
     * mean both is what lets "hide everything by this account" be a single predicate rather than a per-type
     * branch — which matters because blocking has to apply to every type at once.
     */
    @Column(name = "owner_id")
    private UUID ownerId;

    @Column(name = "title", length = 300)
    private String title;

    @Column(name = "body", length = 5000)
    private String body;

    /** The {@code @handle} for {@code USER} and {@code PAGE}; null otherwise. A stronger match signal. */
    @Column(name = "handle", length = 30)
    private String handle;

    /**
     * Pre-filter only. Never the authorization decision — see the class comment.
     */
    @Column(name = "audience", length = 16)
    private String audience;

    @Column(name = "community_id")
    private UUID communityId;

    @Column(name = "language", length = 10)
    private String language;

    /**
     * A prior, not a ranking.
     *
     * <p>Breaks ties between equally relevant matches so that searching a common first name surfaces the
     * account with a thousand followers before one with none. Deliberately small in effect: letting
     * popularity dominate relevance turns search into a leaderboard, and somebody looking for their
     * cousin then cannot find them.
     */
    @Column(name = "popularity", nullable = false)
    private float popularity;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @Column(name = "indexed_at", nullable = false)
    private Instant indexedAt;

    /**
     * The event that produced this row.
     *
     * <p>Lets a reconciliation job report drift between the index and the owning module rather than the two
     * silently diverging. Null for documents written by a direct call rather than by an event.
     */
    @Column(name = "source_event_id")
    private UUID sourceEventId;

    /**
     * {@code POST} only: {@code SHORT_VIDEO}, {@code VIDEO}, {@code IMAGE}, or null for a post without media (V1065).
     *
     * <p>A pre-filter for the Videos tab and the {@code hasMedia} filter. Like {@link #audience} it is never the
     * decision about who may see the post — the content gate still runs on every candidate.
     */
    @Column(name = "media_kind", length = 16)
    private String mediaKind;

    /** {@code USER} only: the profile's verified flag at index time. A filter input, not the badge's source. */
    @Column(name = "verified", nullable = false)
    private boolean verified;

    /**
     * {@code USER} only: {@code CREATOR}, {@code BUSINESS}, or null for a personal account (V1065). A pre-filter
     * for creator search; {@code PROFILE_SEARCHABILITY} is still applied per candidate at query time.
     */
    @Column(name = "account_kind", length = 16)
    private String accountKind;

    protected SearchDocumentEntity() {
        // JPA
    }

    private SearchDocumentEntity(EntityType entityType, UUID entityId, Instant createdAt,
                                 Instant indexedAt) {
        this.entityType = entityType.name();
        this.entityId = entityId;
        this.createdAt = createdAt;
        this.indexedAt = indexedAt;
    }

    /** A person, findable by display name and handle. */
    public static SearchDocumentEntity forUser(UUID userId, String handle, String displayName,
                                               String bio, String language, float popularity,
                                               Instant createdAt, Instant now) {
        SearchDocumentEntity document =
                new SearchDocumentEntity(EntityType.USER, userId, createdAt, now);
        document.ownerId = userId;
        document.handle = handle;
        document.title = displayName;
        document.body = bio;
        document.language = language;
        document.popularity = popularity;
        // Audience is left null for a person: whether a profile is findable is decided by the
        // DISCOVERABLE_BY_SEARCH setting through the privacy gate, not by an audience value. Storing
        // something here would imply a pre-filter that does not apply.
        return document;
    }

    /** A post, findable by its text. */
    public static SearchDocumentEntity forPost(UUID postId, UUID authorId, String body,
                                               String audience, UUID communityId, String language,
                                               float popularity, Instant createdAt, Instant now) {
        SearchDocumentEntity document =
                new SearchDocumentEntity(EntityType.POST, postId, createdAt, now);
        document.ownerId = authorId;
        // No title: a post has no title, and putting its first line in the 'A' weight would rank the
        // opening words of every post above the body of the one that actually answers the query.
        document.body = body;
        document.audience = audience;
        document.communityId = communityId;
        document.language = language;
        document.popularity = popularity;
        return document;
    }

    /** A hashtag, findable by its own text, ranked by use. */
    public static SearchDocumentEntity forHashtag(UUID syntheticId, String tag, float popularity,
                                                  Instant createdAt, Instant now) {
        SearchDocumentEntity document =
                new SearchDocumentEntity(EntityType.HASHTAG, syntheticId, createdAt, now);
        document.title = tag;
        document.popularity = popularity;
        // A hashtag is public by construction: it is a word somebody chose to make discoverable.
        document.audience = "PUBLIC";
        return document;
    }

    // ------------------------------------------------------------------ transitions

    public void refresh(String title, String body, String audience, float popularity, Instant now) {
        this.title = title;
        this.body = body;
        this.audience = audience;
        this.popularity = popularity;
        this.indexedAt = now;
    }

    /** A person's handle, which can now change (PATCH /users/me/handle). */
    public void refreshHandle(String handle) {
        this.handle = handle;
    }

    public void recordSourceEvent(UUID eventId) {
        this.sourceEventId = eventId;
    }

    public void setPopularity(float value) {
        this.popularity = value;
    }

    /** A post's media kind, re-derived on every index pass so a replayed event cannot leave a stale one. */
    public void refreshMediaKind(String mediaKind) {
        this.mediaKind = mediaKind;
    }

    /** A person's verified flag and professional kind, re-derived on every index pass. */
    public void refreshProfileFacts(boolean verified, String accountKind) {
        this.verified = verified;
        this.accountKind = accountKind;
    }

    // ------------------------------------------------------------------ accessors

    public EntityType getEntityType() {
        return EntityType.valueOf(entityType);
    }

    public UUID getEntityId() {
        return entityId;
    }

    public UUID getOwnerId() {
        return ownerId;
    }

    public String getTitle() {
        return title;
    }

    public String getBody() {
        return body;
    }

    public String getHandle() {
        return handle;
    }

    public String getAudience() {
        return audience;
    }

    public UUID getCommunityId() {
        return communityId;
    }

    public String getLanguage() {
        return language;
    }

    public float getPopularity() {
        return popularity;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getIndexedAt() {
        return indexedAt;
    }

    public String getMediaKind() {
        return mediaKind;
    }

    public boolean isVerified() {
        return verified;
    }

    public String getAccountKind() {
        return accountKind;
    }

    /** Never prints the body: it is user content and this can reach a log line. */
    @Override
    public String toString() {
        return "SearchDocumentEntity[%s/%s, owner=%s]".formatted(entityType, entityId, ownerId);
    }

    /** Composite key. Must be a separate type with value semantics for {@code @IdClass}. */
    public static class Key implements Serializable {

        private String entityType;
        private UUID entityId;

        public Key() {
        }

        public Key(EntityType entityType, UUID entityId) {
            this.entityType = entityType.name();
            this.entityId = entityId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key that)) {
                return false;
            }
            return Objects.equals(entityType, that.entityType)
                    && Objects.equals(entityId, that.entityId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(entityType, entityId);
        }
    }
}
