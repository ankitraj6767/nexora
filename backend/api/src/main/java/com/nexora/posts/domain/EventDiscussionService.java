package com.nexora.posts.domain;

import com.nexora.events.api.EventDiscussionStanding;
import com.nexora.events.api.EventHosts;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostDeleted;
import com.nexora.posts.api.PostEvents;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.EventDiscussionRepository;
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
 * An event's discussion thread (brief §24, V1062).
 *
 * <h2>A discussion entry is a post</h2>
 * Carrying an {@code event_id}, exactly as a community post carries a {@code community_id}. So it has comments,
 * reactions, reporting and moderation with no second implementation of any of them — the comment path, the
 * reaction path and report intake all resolve a post through {@link PostVisibility}, whose container stage now
 * includes the event. Writing goes through {@link PostService#create}, so the rate limit, posting restrictions,
 * body limits, media ownership and the audience ceiling all apply unchanged.
 *
 * <h2>Who</h2>
 * The rule is {@link EventDiscussionStanding}, decided in {@code events}: anybody who can see the event reads;
 * the hosts, invited guests and people going or interested write; the host and co-hosts may remove any entry.
 * Blocks are enforced twice — the event gate hides the whole thread from somebody blocked with the host, and the
 * per-post gate hides an individual entry whose author and viewer have blocked each other.
 */
@Service
public class EventDiscussionService {

    private static final Logger log = LoggerFactory.getLogger(EventDiscussionService.class);

    static final String ENDPOINT = "posts.event.discussion";
    static final int DEFAULT_PAGE = 20;
    static final int MAX_PAGE = 50;
    static final int SCAN_MAX = 500;
    static final int SCAN_BATCH = 50;

    /**
     * Host plus co-hosts told about one entry. {@code events} caps co-hosts at twenty; this is the second bound at
     * the publishing layer, for the reason {@code NotificationEventHandler}'s own bounds give.
     */
    static final int MAX_HOSTS_NOTIFIED = 21;

    private final PostService postService;
    private final PostRepository posts;
    private final EventDiscussionRepository threads;
    private final PostVisibility visibility;
    private final SignedCursor cursors;
    private final MediaAccess mediaAccess;
    private final DomainEventPublisher events;
    private final RateLimiter rateLimiter;
    private final Clock clock;
    private final EventHosts hosts;

    public EventDiscussionService(PostService postService,
                                  PostRepository posts,
                                  EventDiscussionRepository threads,
                                  PostVisibility visibility,
                                  SignedCursor cursors,
                                  MediaAccess mediaAccess,
                                  DomainEventPublisher events,
                                  RateLimiter rateLimiter,
                                  Clock clock,
                                  EventHosts hosts) {
        this.hosts = hosts;
        this.postService = postService;
        this.posts = posts;
        this.threads = threads;
        this.visibility = visibility;
        this.cursors = cursors;
        this.mediaAccess = mediaAccess;
        this.events = events;
        this.rateLimiter = rateLimiter;
        this.clock = clock;
    }

    /**
     * The thread, newest first, as this viewer may see it.
     *
     * <p>{@code EVENT_NOT_FOUND} for a viewer who may not see the event, rather than an empty page — an empty page
     * would confirm the event exists. A bounded scan collects readable entries before choosing a cursor from the
     * last visible item. A short page may continue; a scan that cannot find any visible item or establish
     * exhaustion is unavailable rather than exposing a withheld row or claiming the thread has ended.
     */
    @Transactional(readOnly = true)
    public Page<PostView> thread(NexoraPrincipal viewer, UUID eventId, String cursor, Integer limit) {
        if (!visibility.eventStanding(eventId, viewer).canRead()) {
            throw NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND);
        }
        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_POST_LISTS,
                viewer == null || viewer.isAnonymous()
                        ? RateLimiter.accountKey("anonymous")
                        : RateLimiter.userKey(viewer.userId()));

        int size = clamp(limit);
        UUID viewerId = viewerIdOf(viewer);
        String filter = SignedCursor.filterHash(eventId);
        Optional<Cursor> after = cursors.decode(cursor, viewerId, ENDPOINT, filter);

        Instant scanAt = after.map(value -> CursorKeys.instant(value.sortKey())).orElse(null);
        UUID scanId = after.map(Cursor::lastId).orElse(null);
        List<PostView> visible = new ArrayList<>(size + 1);
        int scanned = 0;
        while (scanned < SCAN_MAX) {
            int take = Math.min(SCAN_BATCH, SCAN_MAX - scanned);
            List<PostEntity> fetched = scanId == null
                    ? threads.findThreadFirstPage(eventId, Limit.of(take + 1))
                    : threads.findThreadAfter(eventId, scanAt, scanId, Limit.of(take + 1));
            boolean more = fetched.size() > take;
            List<PostEntity> window = more ? fetched.subList(0, take) : fetched;
            if (window.isEmpty()) {
                return Page.last(visible);
            }
            visible.addAll(postService.hydrateOrdered(viewer, window.stream().map(PostEntity::getId).toList()));
            if (visible.size() > size) {
                return continuation(visible.subList(0, size), viewerId, filter);
            }
            if (!more) {
                return Page.last(visible);
            }
            // Internal iteration only: a withheld candidate's ID/time is never encoded in the client cursor.
            PostEntity tail = window.get(window.size() - 1);
            scanAt = tail.getCreatedAt();
            scanId = tail.getId();
            scanned += window.size();
        }
        // A bounded scan cannot prove exhaustion. Only a visible row can establish a safe continuation.
        if (visible.isEmpty()) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return continuation(visible, viewerId, filter);
    }

    private Page<PostView> continuation(List<PostView> items, UUID viewerId, String filter) {
        PostView last = items.get(items.size() - 1);
        return Page.of(items, cursors.encode(new Cursor(last.createdAt().toString(), last.id(),
                viewerId, ENDPOINT, filter, clock.instant())));
    }

    /**
     * Writes into the thread.
     *
     * <p>Resharing is off for a discussion entry: it is a message in one event's conversation, and a repost would
     * lift it onto a timeline as an out-of-context card. Comments and reactions stay on.
     *
     * @throws NexoraException {@code EVENT_NOT_FOUND}, {@code FORBIDDEN} (no stake in the event), or anything
     *         {@link PostService#create} refuses
     */
    @Transactional
    public PostView post(NexoraPrincipal author, UUID eventId, String body, List<UUID> mediaAssetIds) {
        PostView created = postService.create(author, new PostService.CreatePostCommand(
                body, null, null, false, null, List.of(),
                mediaAssetIds == null ? List.of() : mediaAssetIds,
                null, null, null, null, null, null, null, eventId));
        // In this transaction, so the entry and the intent to tell the hosts commit together. The block gate,
        // preferences, the per-pair budget and grouping are the notification pipeline's, applied at the drain.
        List<UUID> notify = recipients(hosts.hostAndCohostIds(eventId), author.userId());
        if (!notify.isEmpty()) {
            events.publish(new PostEvents.EventDiscussionPosted(Uuid7.generate(), eventId, created.id(),
                    author.userId(), notify, clock.instant()));
        }
        log.info("Event {} discussion post {} by {} ({} host(s) to notify)", eventId, created.id(),
                author.userId(), notify.size());
        return created;
    }

    /**
     * Who hears about a new entry: the host and co-hosts, never the author, each once, bounded.
     *
     * <p>Static so the rule is tested without a database. Blocked pairs are not removed here on purpose — see
     * {@link PostEvents.EventDiscussionPosted}.
     */
    static List<UUID> recipients(List<UUID> hostAndCohosts, UUID authorId) {
        if (hostAndCohosts == null || hostAndCohosts.isEmpty()) {
            return List.of();
        }
        return hostAndCohosts.stream()
                .filter(java.util.Objects::nonNull)
                .filter(id -> !id.equals(authorId))
                .distinct()
                .limit(MAX_HOSTS_NOTIFIED)
                .toList();
    }

    /**
     * Removes somebody's entry from the thread. Host or co-host only; an author removes their own through the
     * ordinary delete.
     *
     * <p>A soft delete with the same side effects the author's own delete has — media released, {@code PostDeleted}
     * raised so derived surfaces purge — with the remover recorded as {@code deletedBy}. The event is part of the
     * lookup, so a host of one event cannot remove a post from another event (or from anywhere else) by id.
     */
    @Transactional
    public void remove(NexoraPrincipal actor, UUID eventId, UUID postId) {
        requireManager(actor, eventId);
        Optional<PostEntity> locked = posts.findEventLiveForUpdate(postId, eventId);
        // The event's authority can change while we wait on the same row as an author deletion.
        // Recheck it before interpreting a missing row or applying any effects.
        requireManager(actor, eventId);
        PostEntity post = locked.orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));

        Instant now = clock.instant();
        post.softDelete(now);
        posts.save(post);
        mediaAccess.detachAll(MediaAccess.AttachmentTarget.POST, postId);
        events.publish(new PostDeleted(Uuid7.generate(), postId, post.getAuthorId(), actor.userId(), true, now));
        log.info("Event {} discussion post {} removed by host {}", eventId, postId, actor.userId());
    }

    private void requireManager(NexoraPrincipal actor, UUID eventId) {
        EventDiscussionStanding standing = visibility.eventStanding(eventId, actor);
        if (!standing.canRead()) {
            throw NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND);
        }
        if (!standing.canManage()) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
    }

    static int clamp(Integer limit) {
        if (limit == null || limit <= 0) {
            return DEFAULT_PAGE;
        }
        return Math.min(limit, MAX_PAGE);
    }

    private static UUID viewerIdOf(NexoraPrincipal viewer) {
        return viewer == null || viewer.isAnonymous() ? null : viewer.userId();
    }
}
