package com.nexora.search.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.id.Uuid7;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostCreated;
import com.nexora.profiles.api.ProfileDirectory;
import com.nexora.search.infrastructure.SearchDocumentRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Keeps the search index in step with the modules that own the content.
 *
 * <h2>Events say what happened; this asks what it currently is</h2>
 * The handler receives {@code PostCreated} and then <b>loads the post</b> through {@link PostAccess} rather
 than
 * indexing anything from the payload. That is not an extra query for its own sake: {@code PostCreated}
 * deliberately carries no body ({@link PostCreated}'s own comment explains why), and loading the current
 * state means an event replayed after an edit indexes what the post now says rather than what it said. The
 * same property makes at-least-once delivery harmless.
 *
 * <h2>Idempotent by construction</h2>
 * Every write is an upsert keyed on {@code (entity_type, entity_id)}. Handed the same event twice, the second
 * pass overwrites the first with identical content. There is no counter to double and no row to duplicate,
 * which is what {@link DomainEventHandler} requires of every handler.
 *
 * <h2>A missing post is a removal, not a failure</h2>
 * If the snapshot comes back empty the post was deleted between the event and the drain. The right response
 * is to delete the document, not to retry: a deleted post left in the index is invisible (the gate drops it)
 * and still consumes a candidate slot on every query, which degrades results silently.
 */
@Component
public class SearchIndexer implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(SearchIndexer.class);

    /**
     * Hashtag popularity is incremented per post rather than recomputed.
     *
     * <p>Recomputing would mean counting every post carrying the tag on every write, which is the one query
     * on this path that would not scale. The counter drifts if an event is replayed — the reconciliation loop
     * reports that rather than the counter pretending to be exact, and popularity is only a tie-breaker, so
     * the cost of a small drift is a slightly different ordering of equally relevant results.
     */
    private static final float HASHTAG_INCREMENT = 1.0f;

    private final SearchDocumentRepository documents;
    private final PostAccess posts;
    private final ProfileDirectory profiles;
    private final Clock clock;

    public SearchIndexer(SearchDocumentRepository documents,
                         PostAccess posts,
                         ProfileDirectory profiles,
                         Clock clock) {
        this.documents = documents;
        this.posts = posts;
        this.profiles = profiles;
        this.clock = clock;
    }

    /**
     * Enforcement actions whose content target must stop being findable. Only a removal: a sensitive or
     * age-restricted label keeps the post findable by the viewers the read-time label gate admits, and a geo
     * restriction depends on the searcher's country, which only the read-time gate knows.
     */
    static final Set<String> REMOVING_ACTIONS = Set.of("CONTENT_REMOVAL");

    @Override
    public Set<String> handles() {
        return Set.of(PostCreated.TYPE, com.nexora.identity.api.IdentityEvents.HandleChanged.TYPE,
                com.nexora.posts.api.PostEvents.PostArchived.TYPE,
                com.nexora.posts.api.PostEvents.PostUnarchived.TYPE,
                com.nexora.posts.api.PostEvents.PostRemovedByCommunity.TYPE,
                // W11: the event path is now the primary one for people-search; SearchReconciliationWorker stays
                // as the safety net for accounts that predate the index and for any event that is lost.
                com.nexora.profiles.api.ProfileEvents.ProfileUpdated.TYPE,
                com.nexora.identity.api.IdentityEvents.UserStateChanged.TYPE,
                com.nexora.posts.api.PostDeleted.TYPE,
                com.nexora.posts.api.PostEvents.PostUpdated.TYPE,
                com.nexora.posts.api.PostEvents.PostAudienceChanged.TYPE,
                com.nexora.moderation.api.ModerationEvents.EnforcementApplied.TYPE,
                com.nexora.moderation.api.ModerationEvents.EnforcementReversed.TYPE);
    }

    @Override
    public String handlerName() {
        return "search-indexer";
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        if (PostCreated.TYPE.equals(event.getEventType())) {
            UUID postId = uuid(payload, "postId");
            if (postId != null) {
                indexPost(postId, event.getId());
            }
        } else if (com.nexora.posts.api.PostEvents.PostArchived.TYPE.equals(event.getEventType())
                || com.nexora.posts.api.PostEvents.PostRemovedByCommunity.TYPE.equals(event.getEventType())) {
            // A community removal (V1078) is an archive the author cannot undo, and is dropped the same way.
            // Archived: hidden from everybody but the author, so it must not be findable. Removed outright rather
            // than through indexPost, so hashtag popularity is not bumped on the way out.
            UUID postId = uuid(payload, "postId");
            if (postId != null) {
                removePost(postId);
            }
        } else if (com.nexora.posts.api.PostEvents.PostUnarchived.TYPE.equals(event.getEventType())) {
            // Back in its audience: re-read and re-indexed from the current state, like PostCreated. The snapshot is
            // empty if it was re-archived or deleted before this drained, which indexPost treats as a removal.
            UUID postId = uuid(payload, "postId");
            if (postId != null) {
                indexPost(postId, event.getId());
            }
        } else if (com.nexora.identity.api.IdentityEvents.HandleChanged.TYPE.equals(event.getEventType())) {
            // A pointer, not the handle: the account is re-read, so a delayed event cannot write a stale one.
            UUID userId = uuid(payload, "userId");
            if (userId != null) {
                indexUser(userId);
            }
        } else {
            handleLifecycle(event, payload);
        }
    }

    /**
     * The W11 consumers: profile edits, account state, post edits and audience changes, deletion, and enforcement.
     *
     * <p>Every branch re-reads current state (or removes), never indexes from the payload — the same rule as
     * {@link #indexPost}. A malformed payload is skipped rather than thrown: it will not become well-formed on retry.
     */
    private void handleLifecycle(OutboxEvent event, JsonNode payload) {
        String type = event.getEventType();
        if (com.nexora.profiles.api.ProfileEvents.ProfileUpdated.TYPE.equals(type)) {
            UUID userId = uuid(payload, "userId");
            if (userId != null && touchesSearchableField(payload)) {
                indexUser(userId);
            }
        } else if (com.nexora.identity.api.IdentityEvents.UserStateChanged.TYPE.equals(type)) {
            // Deactivated, suspended, banned, deletion-pending: indexUser removes the person document because
            // ProfileDirectory.indexable declines anything not findable. Reactivated: the same call puts it back.
            // Only the person document — the account's posts stay indexed and are gated at read time on the
            // author's account state, so a reactivation does not need to re-index every post it ever wrote.
            UUID userId = uuid(payload, "userId");
            if (userId != null) {
                indexUser(userId);
            }
        } else if (com.nexora.posts.api.PostDeleted.TYPE.equals(type)) {
            UUID postId = uuid(payload, "postId");
            if (postId != null) {
                removePost(postId);
            }
        } else if (com.nexora.posts.api.PostEvents.PostUpdated.TYPE.equals(type)) {
            // Only a published text edit changes what the index holds; location and feeling are not indexed, and
            // a still-scheduled post is indexed when it publishes.
            UUID postId = uuid(payload, "postId");
            if (postId != null && flag(payload, "textChanged") && flag(payload, "published")) {
                indexPost(postId, event.getId());
            }
        } else if (com.nexora.posts.api.PostEvents.PostAudienceChanged.TYPE.equals(type)) {
            // Re-read, so the document's audience pre-filter follows the post: narrowed to PRIVATE removes it
            // (indexPost's rule), narrowed to FRIENDS/FOLLOWERS keeps it for the viewers the gate still admits and
            // stops it being a PUBLIC candidate, widened makes it one again.
            UUID postId = uuid(payload, "postId");
            if (postId != null) {
                indexPost(postId, event.getId());
            }
        } else if (com.nexora.moderation.api.ModerationEvents.EnforcementApplied.TYPE.equals(type)) {
            UUID targetId = uuid(payload, "targetId");
            if (targetId != null && "POST".equals(text(payload, "targetType"))
                    && REMOVING_ACTIONS.contains(text(payload, "action"))) {
                removePost(targetId);
            }
        } else if (com.nexora.moderation.api.ModerationEvents.EnforcementReversed.TYPE.equals(type)) {
            // The removal was overturned: re-read and re-index. If the post has since been deleted or archived the
            // snapshot is empty and this is a removal, which is also correct.
            UUID targetId = uuid(payload, "targetId");
            if (targetId != null && "POST".equals(text(payload, "targetType"))) {
                indexPost(targetId, event.getId());
            }
        }
    }

    /** True unless the payload names its changed fields and none of them is one people-search indexes. */
    private static boolean touchesSearchableField(JsonNode payload) {
        JsonNode fields = payload.get("changedFields");
        if (fields == null || !fields.isArray()) {
            return true;
        }
        for (JsonNode field : fields) {
            if (com.nexora.profiles.api.ProfileEvents.ProfileUpdated.SEARCHABLE_FIELDS.contains(field.asText())) {
                return true;
            }
        }
        return false;
    }

    private static boolean flag(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value != null && value.asBoolean(false);
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }

    // ------------------------------------------------------------------ posts

    /**
     * Indexes or removes one post.
     *
     * <p>Public so the reconciliation loop and the moderation module can call it directly. A removed post and
     * a hidden post are both "should not be findable", and having one method for both means there is one place
     * that decides what findable means.
     */
    @Transactional
    public void indexPost(UUID postId, UUID sourceEventId) {
        Optional<PostAccess.PostSearchSnapshot> snapshot = posts.searchSnapshot(postId);

        if (snapshot.isEmpty()) {
            int removed = documents.remove(
                    SearchDocumentEntity.EntityType.POST.name(), postId);
            if (removed > 0) {
                log.debug("Post {} is gone; removed its search document", postId);
            }
            return;
        }

        PostAccess.PostSearchSnapshot post = snapshot.get();
        Instant now = clock.instant();

        // PRIVATE is not indexed at all. Every other audience is, because a FRIENDS post has to be findable
        // by the author's friends and the gate is what decides who those are. PRIVATE has an audience of
        // exactly one person, who does not need an index to find their own note — so indexing it would add a
        // row that can only ever be filtered out.
        if ("PRIVATE".equals(post.audience())) {
            documents.remove(SearchDocumentEntity.EntityType.POST.name(), postId);
            return;
        }

        // A community post is not indexed either, and this is a security decision rather than a product one.
        //
        // `SearchService.gatePosts` re-applies the visibility evaluator to every candidate, but it cannot supply
        // the container gate: resolving "may this viewer read that community" needs `communities`, and the
        // evaluator's no-container overload defaults to NOT_APPLICABLE — so an indexed community post would be
        // gated as though it were an ordinary one and become findable by anybody the *audience* admits,
        // regardless of the community. A PUBLIC post in a private community would be world-searchable.
        //
        // Excluding it here rather than filtering at query time is the same choice `gatePosts` already makes for
        // CUSTOM audiences: under-inclusive and safe, and enforced at the one place that decides what "findable"
        // means rather than at every reader. The cost is stated plainly — community posts are not discoverable
        // through global search, only within their community — and making them discoverable needs a container
        // gate in `gatePosts`, which needs a `communities` dependency this module does not have.
        //
        // `remove` as well as `return`, so a post that is moved into a community (or one indexed before this
        // rule existed) loses its document rather than lingering as an orphan the gate cannot protect.
        if (post.communityId() != null) {
            documents.remove(SearchDocumentEntity.EntityType.POST.name(), postId);
            return;
        }

        SearchDocumentEntity document = documents
                .find(SearchDocumentEntity.EntityType.POST.name(), postId)
                .orElseGet(() -> SearchDocumentEntity.forPost(
                        postId, post.authorId(), post.body(), post.audience(), post.communityId(),
                        post.language(), post.engagement(), post.createdAt(), now));

        document.refresh(null, post.body(), post.audience(), post.engagement(), now);
        // V1065: what the Videos tab and the hasMedia filter narrow on. Re-derived on every pass, like the body.
        document.refreshMediaKind(post.mediaKind());
        document.recordSourceEvent(sourceEventId);
        documents.save(document);

        for (String tag : post.hashtags()) {
            bumpHashtag(tag, now);
        }
    }

    /** Removes a post from the index. Called on delete and on a moderation removal. */
    @Transactional
    public void removePost(UUID postId) {
        documents.remove(SearchDocumentEntity.EntityType.POST.name(), postId);
    }

    // ------------------------------------------------------------------ people

    /**
     * Indexes or removes one account.
     *
     * <p>Removal happens when {@link ProfileDirectory#indexable} declines the account — which it does for
     * anything not {@code ACTIVE}. That is how a suspension takes a person out of people-search: not by a
     * filter at query time that could be forgotten, but by the document ceasing to exist.
     */
    @Transactional
    public void indexUser(UUID userId) {
        Optional<ProfileDirectory.Indexable> indexable = profiles.indexable(userId);

        if (indexable.isEmpty()) {
            int removed = documents.remove(SearchDocumentEntity.EntityType.USER.name(), userId);
            if (removed > 0) {
                log.debug("Account {} is not indexable; removed its search document", userId);
            }
            return;
        }

        ProfileDirectory.Indexable profile = indexable.get();
        Instant now = clock.instant();

        SearchDocumentEntity document = documents
                .find(SearchDocumentEntity.EntityType.USER.name(), userId)
                .orElseGet(() -> SearchDocumentEntity.forUser(
                        userId, profile.handle(), profile.displayName(), profile.bio(),
                        profile.language(), profile.popularity(),
                        profile.joinedAt() == null ? now : profile.joinedAt(), now));

        // The handle is refreshed as well as the display name: handles change (PATCH /users/me/handle), and an index
        // still carrying the old one would make the person findable under a name they deliberately stopped using.
        document.refresh(profile.displayName(), profile.bio(), null, profile.popularity(), now);
        document.refreshHandle(profile.handle());
        // V1065: the verified and creator/business filters. The reconciliation loop re-runs this for every
        // account, so a verification or a role grant reaches search within one traversal.
        document.refreshProfileFacts(profile.verified(), profile.professionalKind());
        documents.save(document);
    }

    /** Removes an account from the index. Called by deactivation, suspension and the deletion saga. */
    @Transactional
    public void removeUser(UUID userId) {
        documents.removeAllOwnedBy(userId);
    }

    // ------------------------------------------------------------------ hashtags

    /**
     * Increments a hashtag's use count, creating its document on first use.
     *
     * <p>The document id is <b>derived from the tag text</b> rather than generated, so the same tag always
     * maps to the same row without a lookup table. A generated id would need a uniqueness constraint on the
     * text and a select-then-insert on every post, which is a race under concurrency.
     */
    private void bumpHashtag(String tag, Instant now) {
        if (tag == null || tag.isBlank() || tag.length() > 200) {
            return;
        }

        UUID hashtagId = hashtagId(tag);
        SearchDocumentEntity document = documents
                .find(SearchDocumentEntity.EntityType.HASHTAG.name(), hashtagId)
                .orElseGet(() -> SearchDocumentEntity.forHashtag(hashtagId, tag, 0f, now, now));

        document.setPopularity(document.getPopularity() + HASHTAG_INCREMENT);
        documents.save(document);
    }

    /**
     * A stable id for a hashtag.
     *
     * <p>{@code nameUUIDFromBytes} is a UUIDv3 (MD5) name-based uuid. MD5 is unfit for anything security-
     * bearing and is fine here, because the only property required is that the same tag produces the same
     * id — there is no secret, and a collision would merge two tags' counts rather than grant access to
     * anything. Spelled out because "MD5" in a codebase deserves an explanation rather than a reader's
     * suspicion.
     */
    static UUID hashtagId(String tag) {
        return UUID.nameUUIDFromBytes(
                ("nexora:hashtag:" + tag.toLowerCase(java.util.Locale.ROOT))
                        .getBytes(StandardCharsets.UTF_8));
    }

    /** Generates an id for callers that need one and have no natural key. */
    static UUID freshId() {
        return Uuid7.generate();
    }

    private static UUID uuid(JsonNode node, String field) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) {
            return null;
        }
        try {
            return UUID.fromString(value.asText());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
