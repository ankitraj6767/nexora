package com.nexora.posts.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.HashtagFollows;
import com.nexora.posts.infrastructure.HashtagStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Following hashtags.
 *
 * <h2>What a follow does</h2>
 * It shapes the viewer's own ranking and nothing else: the home feed's interest term rewards candidates that
 * carry a followed tag, and the discover surface prefers them. A follow is never visible to anybody else — there
 * is no follower count on a tag and no list of who follows one, because "who follows #pride in this town" is a
 * question nobody should be able to ask this product.
 *
 * <h2>Blocked tags</h2>
 * Following a tag T&amp;S has blocked is refused, and an existing follow of a tag that is blocked later stops
 * counting everywhere at once ({@link HashtagStore#followedTags} excludes it) without being deleted, so an unblock
 * restores it.
 */
@Service
public class HashtagFollowService implements HashtagFollows {

    private static final Logger log = LoggerFactory.getLogger(HashtagFollowService.class);

    /**
     * Most tags one account may follow.
     *
     * <p>A bound the ranker relies on — it reads the whole set on every home-feed page — and far above any honest
     * use. A thousand followed tags is not curation.
     */
    static final int MAX_FOLLOWS = 1_000;

    private static final String LIST_ENDPOINT = "posts.hashtags.followed";

    private final HashtagStore store;
    private final RateLimiter rateLimiter;
    private final SignedCursor cursors;
    private final Clock clock;

    public HashtagFollowService(HashtagStore store, RateLimiter rateLimiter, SignedCursor cursors, Clock clock) {
        this.store = store;
        this.rateLimiter = rateLimiter;
        this.cursors = cursors;
        this.clock = clock;
    }

    /**
     * Follows a tag. Idempotent: following twice is one follow and not an error.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for something that is not a hashtag, {@code NOT_FOUND} for
     *         a blocked tag (the same answer hashtag search gives it), {@code UNPROCESSABLE} at the cap,
     *         {@code RATE_LIMITED}
     */
    @Transactional
    public FollowState follow(NexoraPrincipal actor, String rawTag) {
        String tag = requireTag(rawTag);
        rateLimiter.consumeOrThrow(RateLimitPolicy.HASHTAG_FOLLOW, RateLimiter.userKey(actor.userId()));
        // The unique edge covers equal tags, not the account-wide number of distinct follows.
        store.lockFollowOwner(actor.userId());
        if (store.isBlocked(tag)) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        if (store.followedAmong(actor.userId(), List.of(tag)).isEmpty()
                && store.countFollows(actor.userId()) >= MAX_FOLLOWS) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "You're following the most hashtags you can. Unfollow one first.");
        }
        boolean created = store.follow(actor.userId(), tag, clock.instant());
        if (created) {
            log.debug("{} followed #{}", actor.userId(), tag);
        }
        return new FollowState(tag, true);
    }

    /** Unfollows. Idempotent. Not rate limited: taking something away must always be possible. */
    @Transactional
    public FollowState unfollow(NexoraPrincipal actor, String rawTag) {
        String tag = requireTag(rawTag);
        store.unfollow(actor.userId(), tag);
        return new FollowState(tag, false);
    }

    /** The caller's own follows, newest first. */
    @Transactional(readOnly = true)
    public Page<FollowedHashtag> followed(NexoraPrincipal actor, String cursor, int limit) {
        int size = Math.min(Math.max(limit, 1), 100);
        Optional<Cursor> after = cursors.decode(cursor, actor.userId(), LIST_ENDPOINT, LIST_ENDPOINT);
        Instant afterAt = null;
        String afterTag = null;
        if (after.isPresent()) {
            String[] key = CursorKeys.split(after.get().sortKey(), 2);
            afterAt = CursorKeys.instant(key[0]);
            afterTag = new String(java.util.Base64.getUrlDecoder().decode(key[1]),
                    java.nio.charset.StandardCharsets.UTF_8);
        }
        List<HashtagStore.Follow> rows = store.followsPage(actor.userId(), afterAt, afterTag, size + 1);
        boolean more = rows.size() > size;
        List<HashtagStore.Follow> page = more ? rows.subList(0, size) : rows;
        String next = null;
        if (more) {
            HashtagStore.Follow last = page.get(page.size() - 1);
            // The tag is base64url-encoded in the key: a Unicode tag may contain anything the scanner calls a
            // letter, and the key's own separators must never be among them.
            String encodedTag = java.util.Base64.getUrlEncoder().withoutPadding()
                    .encodeToString(last.tag().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            // The tag's hash stands in for the id the cursor format requires; the key carries the real tiebreak.
            next = cursors.encode(new Cursor(CursorKeys.join(last.followedAt().toString(), encodedTag),
                    UUID.nameUUIDFromBytes(last.tag().getBytes(java.nio.charset.StandardCharsets.UTF_8)),
                    actor.userId(), LIST_ENDPOINT, LIST_ENDPOINT, clock.instant()));
        }
        return Page.of(page.stream().map(row -> new FollowedHashtag(row.tag(), row.followedAt())).toList(), next);
    }

    /**
     * A tag's header — {@code GET /hashtags/{tag}}.
     *
     * <h2>{@code postCount} is approximate, and says so</h2>
     * It is {@code posts_hashtag.post_count}: bumped once per publication by {@code HashtagStore#registerUsage} and
     * never decremented, so it counts deleted posts, and posts of every audience rather than the ones this viewer
     * can open. Counting live, visible posts exactly would mean gating every post carrying the tag on every header
     * read, which on a popular tag is the whole timeline. A client should render it as "about N posts". Zero for a
     * tag nobody has used yet (a tag can be followed before its first post).
     *
     * <p>{@code following} is null for an anonymous caller — there is nobody to follow it — and is absent from the
     * JSON, never {@code false}, so a client cannot mistake "signed out" for "not following".
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code INVALID_HASHTAG}), {@code NOT_FOUND} for a blocked
     *         tag
     */
    @Transactional(readOnly = true)
    public HashtagSummary summary(NexoraPrincipal viewer, String rawTag) {
        String tag = requireTag(rawTag);
        if (store.isBlocked(tag)) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        long postCount = store.postCount(tag).orElse(0L);
        Boolean following = viewer == null || viewer.isAnonymous()
                ? null
                : !store.followedAmong(viewer.userId(), List.of(tag)).isEmpty();
        return new HashtagSummary(tag, following, postCount);
    }

    /**
     * @param tag       normalised, without its {@code #}
     * @param following whether the caller follows it; null (absent) when anonymous
     * @param postCount approximate — see {@link #summary}
     */
    public record HashtagSummary(String tag, Boolean following, long postCount) {
    }

    // ------------------------------------------------------------------ HashtagFollows

    @Override
    @Transactional(readOnly = true)
    public Set<String> followedTags(UUID userId, int limit) {
        if (userId == null) {
            return Set.of();
        }
        return store.followedTags(userId, Math.min(Math.max(limit, 1), MAX_FOLLOWS));
    }

    @Override
    @Transactional(readOnly = true)
    public Set<String> followedAmong(UUID userId, Collection<String> tags) {
        if (userId == null || tags == null || tags.isEmpty()) {
            return Set.of();
        }
        return store.followedAmong(userId, tags);
    }

    private static String requireTag(String rawTag) {
        String tag = HashtagFollows.normalise(rawTag);
        if (tag == null) {
            throw NexoraException.validation("tag", "INVALID_HASHTAG",
                    "That isn't a hashtag. Use letters, numbers and underscores.");
        }
        return tag;
    }

    /** @param following the state after the call, so a client can render the button without a second read */
    public record FollowState(String tag, boolean following) {
    }

    public record FollowedHashtag(String tag, Instant followedAt) {
    }
}
