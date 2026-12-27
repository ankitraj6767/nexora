package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.PageRequest;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.BookmarkRepository;
import com.nexora.posts.infrastructure.PostRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Saving and unsaving posts.
 *
 * <h2>A bookmark row is a candidate, not an authorization decision</h2>
 * The single most important property here, and the same one {@code feed} rests on. Saving a post requires it to
 * be visible <em>now</em>; reading the list re-applies the full privacy gate to every entry through
 * {@link com.nexora.posts.api.PostFeedHydration}. So a post whose author later narrows its audience, deletes
 * it, or blocks the saver simply stops appearing — no row has to be found and purged, and there is no window in
 * which a stale bookmark serves content the author has withdrawn.
 *
 * <p>That is why {@link #list} does not filter anything itself and why the returned page can be shorter than
 * the number of rows read. A caller must not infer end-of-list from a short page; the cursor decides.
 *
 * <h2>Nothing about a bookmark reaches the post's author</h2>
 * No event, no counter, no field on any projection. Saving is a private note to yourself, which is precisely
 * why it is a separate action from reacting — see {@link BookmarkEntity}. A "42 people saved this" number would
 * undo that by aggregation, so none is computed anywhere.
 */
@Service
public class BookmarkService {

    private static final Logger log = LoggerFactory.getLogger(BookmarkService.class);

    private static final int PAGE_MAX = 50;
    private static final String ENDPOINT = "posts.bookmarks";

    /**
     * How many distinct collections one account may have.
     *
     * <p>Not a storage limit. Collections are chosen from a list in the UI, and a list of two hundred is one
     * nobody can pick from — the cap keeps the feature usable rather than protecting the database.
     */
    public static final int MAX_COLLECTIONS = 50;

    private final BookmarkRepository bookmarks;
    private final AccountDirectory accounts;
    private final PostRepository posts;
    private final PostVisibility visibility;
    private final com.nexora.posts.api.PostFeedHydration hydration;
    private final SignedCursor cursors;
    private final NexoraProperties.Limits limits;
    private final Clock clock;

    public BookmarkService(BookmarkRepository bookmarks,
                          AccountDirectory accounts,
                          PostRepository posts,
                          PostVisibility visibility,
                          com.nexora.posts.api.PostFeedHydration hydration,
                          SignedCursor cursors,
                          NexoraProperties properties,
                          Clock clock) {
        this.bookmarks = bookmarks;
        this.accounts = accounts;
        this.posts = posts;
        this.visibility = visibility;
        this.hydration = hydration;
        this.cursors = cursors;
        this.limits = properties.limits();
        this.clock = clock;
    }

    // ------------------------------------------------------------------ write

    /**
     * Saves a post, or re-files one already saved.
     *
     * <p>Idempotent, and deliberately shaped as a {@code PUT}: saving something twice is a normal consequence of
     * a double tap or a retried request, and answering {@code 409} would make a client show an error for an
     * action that already succeeded. A second call with a different collection moves it, unless the caller
     * explicitly requests an add-only save that preserves a previously selected collection.
     *
     * @throws NexoraException {@code POST_NOT_FOUND} when the post is absent, deleted, or invisible to the
     *         caller — one response for all three, because distinguishing them would make this endpoint a probe
     *         for the existence of posts the caller may not read
     */
    @Transactional
    public Saved save(NexoraPrincipal actor, UUID postId, String collection, boolean preserveExisting) {
        UUID userId = actor.userId();
        if (preserveExisting && collection != null) {
            throw NexoraException.validation("collection", "CONFLICT",
                    "Omit the collection when preserving an existing bookmark.");
        }
        String cleaned = normaliseCollection(collection);

        // The gate first. Saving is a read of somebody else's content, so it has to pass the same check the
        // post's own page does — and PostVisibility is the one place that decision is made.
        PostEntity post = posts.findLive(postId)
                // Not while scheduled: there is nothing published to save yet.
                .filter(candidate -> !candidate.isScheduled())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        visibility.enforce(actor, post);

        lockBookmarkOwner(actor);
        Optional<BookmarkEntity> existing = bookmarks.find(userId, postId);
        if (existing.isPresent()) {
            BookmarkEntity bookmark = existing.get();
            boolean moved = !java.util.Objects.equals(bookmark.getCollection(), cleaned);
            if (!preserveExisting && moved) {
                requireCollectionHeadroom(userId, cleaned);
                bookmark.refile(cleaned);
                bookmarks.save(bookmark);
            }
            return new Saved(postId, bookmark.getCollection(), bookmark.getCreatedAt(), false);
        }

        requireCollectionHeadroom(userId, cleaned);

        Instant now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.MICROS);
        BookmarkEntity bookmark = BookmarkEntity.of(userId, postId, cleaned, now);
        bookmarks.save(bookmark);

        // Debug, not info. A bookmark is private, and logging one at info level puts "who saved what" into the
        // operational log at the volume of a hot path — which is a disclosure surface with a retention policy
        // nobody reads.
        log.debug("Bookmark added by {} for post {}", userId, postId);
        return new Saved(postId, cleaned, now, true);
    }

    /**
     * Removes a bookmark.
     *
     * <p>Idempotent: unsaving something that is not saved is success, not {@code 404}. The caller's intent is
     * "this should not be in my list", and that is already true. It also avoids leaking whether the post exists
     * at all, since no gate runs here — you may always unsave, including a post that has since been deleted or
     * made invisible to you, which is the case where being unable to is most annoying.
     */
    @Transactional
    public void remove(NexoraPrincipal actor, UUID postId) {
        lockBookmarkOwner(actor);
        bookmarks.find(actor.userId(), postId).ifPresent(bookmarks::delete);
        log.debug("Bookmark removed by {} for post {}", actor.userId(), postId);
    }

    /**
     * Renames a collection.
     *
     * @throws NexoraException {@code NOT_FOUND} when the caller has no bookmarks under that name, so a rename
     *         cannot be used to discover which collection names exist on another account (it cannot anyway —
     *         everything here is scoped to the caller — but the code is honest about the shape)
     */
    @Transactional
    public int renameCollection(NexoraPrincipal actor, String from, String to) {
        String oldName = normaliseCollection(from);
        String newName = normaliseCollection(to);
        if (oldName == null) {
            throw NexoraException.validation("from", "REQUIRED",
                    "Name the collection you want to rename.");
        }
        if (newName == null) {
            throw NexoraException.validation("to", "REQUIRED", "Give the collection a new name.");
        }

        lockBookmarkOwner(actor);
        int moved = bookmarks.renameCollection(actor.userId(), oldName, newName);
        if (moved == 0) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        log.info("{} renamed a bookmark collection across {} row(s)", actor.userId(), moved);
        return moved;
    }

    // ------------------------------------------------------------------ read

    /**
     * The caller's saved posts, newest saved first.
     *
     * <p>Every entry is re-gated by hydration, so this page is a candidate set. See the class comment.
     *
     * @param collection null for every collection, {@code ""} for the default unlabelled one
     */
    @Transactional(readOnly = true)
    public Page<PostView> list(NexoraPrincipal actor, String collection, Integer limit, String cursor) {
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), PAGE_MAX);
        UUID userId = actor.userId();

        boolean defaultCollectionOnly = collection != null && collection.isBlank();
        String filter = defaultCollectionOnly ? null : normaliseCollection(collection);
        // Collection labels are ordinary user text, never sentinel values. Version the filter scope so
        // an outstanding cursor from the old ambiguous scheme requires the existing reload path.
        String mode = defaultCollectionOnly ? "DEFAULT" : filter == null ? "ALL" : "NAMED";
        String filterHash = SignedCursor.filterHash(ENDPOINT, "v3", mode, filter);

        Instant before = null;
        UUID beforePostId = null;
        Optional<Cursor> decoded = cursors.decode(cursor, userId, ENDPOINT, filterHash);
        if (decoded.isPresent()) {
            before = CursorKeys.instant(decoded.get().sortKey());
            beforePostId = decoded.get().lastId();
        }

        // One extra row, the standard keyset trick, so "is there another page" costs no second query.
        Limit fetch = Limit.of(size + 1);
        List<BookmarkEntity> rows = defaultCollectionOnly
                ? bookmarks.findDefaultCollectionPage(userId, before, beforePostId, fetch)
                : bookmarks.findPage(userId, filter, before, beforePostId, fetch);

        boolean hasMore = rows.size() > size;
        List<BookmarkEntity> page = hasMore ? rows.subList(0, size) : rows;

        String nextCursor = null;
        if (hasMore) {
            BookmarkEntity last = page.get(page.size() - 1);
            nextCursor = cursors.encode(new Cursor(last.getCreatedAt().toString(), last.getPostId(),
                    userId, ENDPOINT, filterHash, clock.instant()));
        }

        // The cursor is built from the bookmark rows and the items from what survives the gate. Those two counts
        // can differ, and that is correct: pagination has to advance over rows the viewer can no longer see, or
        // a single withdrawn post would stall the list forever.
        List<PostView> items = hydration.hydrate(actor,
                page.stream().map(BookmarkEntity::getPostId).toList());

        return Page.of(items, nextCursor);
    }

    /** The caller's collections with a count each. */
    @Transactional(readOnly = true)
    public List<CollectionView> collections(NexoraPrincipal actor) {
        List<CollectionView> views = new ArrayList<>();
        for (Object[] row : bookmarks.countByCollection(actor.userId())) {
            String name = (String) row[0];
            long count = ((Number) row[1]).longValue();
            views.add(new CollectionView(name, count, name == null));
        }
        return List.copyOf(views);
    }

    @Transactional(readOnly = true)
    public long count(NexoraPrincipal actor) {
        return bookmarks.countForUser(actor.userId());
    }

    /** Whether the caller has saved one post. For the single-post read path. */
    @Transactional(readOnly = true)
    public boolean isSaved(UUID userId, UUID postId) {
        return userId != null && bookmarks.find(userId, postId).isPresent();
    }

    // ------------------------------------------------------------------ helpers

    /** All own collection writes share the same short account row lock. */
    private void lockBookmarkOwner(NexoraPrincipal actor) {
        var state = accounts.lockStateForSecurityChange(actor.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        if (!state.canAuthenticate()) {
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        if (!state.canWrite()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }
    }

    /**
     * Refuses a new collection name once the caller is at the ceiling.
     *
     * <p>Checked only when the name is one they do not already use, so re-filing into an existing collection
     * always works even at the cap — otherwise hitting the limit would freeze the whole feature rather than
     * just the creation of new collections.
     */
    private void requireCollectionHeadroom(UUID userId, String collection) {
        if (collection == null) {
            return;
        }
        List<Object[]> existing = bookmarks.countByCollection(userId);
        boolean known = existing.stream().anyMatch(row -> collection.equals(row[0]));
        if (known) {
            return;
        }
        long distinct = existing.stream().filter(row -> row[0] != null).count();
        if (distinct >= MAX_COLLECTIONS) {
            throw NexoraException.validation("collection", "TOO_MANY",
                    "You can have up to %d collections.".formatted(MAX_COLLECTIONS));
        }
    }

    /** Trims, and treats blank as the default collection rather than as a collection named "". */
    private static String normaliseCollection(String raw) {
        if (raw == null) {
            return null;
        }
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) {
            return null;
        }
        if (trimmed.length() > BookmarkEntity.COLLECTION_MAX) {
            throw NexoraException.validation("collection", "TOO_LONG",
                    "Collection names can be up to %d characters."
                            .formatted(BookmarkEntity.COLLECTION_MAX));
        }
        return trimmed;
    }

    /**
     * @param created false when the post was already saved, so a client can distinguish "saved" from
     *               "already saved" without a second request. Both are success
     */
    public record Saved(UUID postId, String collection, Instant savedAt, boolean created) {
    }

    /** @param isDefault true for the unlabelled collection, whose {@code name} is null */
    public record CollectionView(String name, long count, boolean isDefault) {
    }
}
