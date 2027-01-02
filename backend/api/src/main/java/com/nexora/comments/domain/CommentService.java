package com.nexora.comments.domain;

import com.nexora.comments.api.CommentView;
import com.nexora.comments.infrastructure.CommentControlRepository;
import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.comments.api.CommentCreated;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.text.LinearScanner;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.domain.PostEntity;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.reactions.api.ReactionTarget;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.Relationship;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Comments.
 *
 * <h2>Three independent gates, in order</h2>
 * <ol>
 *   <li><b>Post visibility.</b> Asked through {@link PostAccess}, so a comment attempt on an invisible post
 *       returns the post's own {@code 404} and cannot be used to probe for it.</li>
 *   <li><b>The post's reply scope.</b> Chosen by the author at compose time. Most harassment arrives through
 *       replies, and the moment someone is best able to judge that risk is while writing.</li>
 *   <li><b>The author's standing comment controls.</b> Who may comment at all, who is held for review, and a
 *       keyword list.</li>
 * </ol>
 *
 * <p>All three must pass. They are separate because they answer different questions and are set at different
 * times, and collapsing them into one setting would mean a user cannot say "generally open, but locked down
 * on this one post".
 *
 * <h2>Held is not silent</h2>
 * A held comment is stored, visible to its own author, and labelled as awaiting approval. Accepting it and
 * showing it only to its author without saying so is shadow banning: the commenter keeps talking to an
 * audience of one while believing otherwise. Saying so plainly is worse for engagement and better for
 * everyone in the conversation.
 */
@Service
public class CommentService implements com.nexora.comments.api.CommentAccess {

    private static final Logger log = LoggerFactory.getLogger(CommentService.class);

    private static final int THREAD_PAGE = 100;

    /** Signed-cursor endpoint binding for a thread read. */
    private static final String THREAD_ENDPOINT = "comments.thread";

    /** How many newest, and how many most-liked, roots the {@code RELEVANT} order ranks. */
    static final int RELEVANT_CANDIDATES = 300;
    /** Per-actor, per-post brake. Distinct from the global comment limiter; this is the pile-on brake. */
    private static final Duration PILE_ON_WINDOW = Duration.ofHours(1);
    private static final long PILE_ON_LIMIT = 20;

    private final CommentRepository comments;
    private final CommentControlRepository controls;
    private final PostAccess postAccess;
    private final PrivacyDecisionService privacy;
    private final CommentReaderGate readerGate;
    private final AccountDirectory accounts;
    private final ViewerReactions reactions;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final Clock clock;
    /** Limits with runtime overrides applied; read through {@link #limits()} at the point of use. */
    private final com.nexora.platform.config.EffectiveLimits effectiveLimits;
    private final com.nexora.platform.security.LinkGuard linkGuard;
    private final com.nexora.platform.pagination.SignedCursor cursors;
    /** The post author's temporary interaction limits: a limited commenter's comment is held silently. */
    private final com.nexora.socialgraph.api.InteractionLimits interactionLimits;
    /** The viewer's muted keywords, which collapse matching comments in the threads they read. */
    private final com.nexora.socialgraph.api.MutedKeywords mutedKeywords;

    private final CommentGifSupport gifSupport;

    CommentService(CommentRepository comments,
                          CommentControlRepository controls,
                          PostAccess postAccess,
                          PrivacyDecisionService privacy,
                          CommentReaderGate readerGate,
                          AccountDirectory accounts,
                          ViewerReactions reactions,
                          RateLimiter rateLimiter,
                          DomainEventPublisher events,
                          Clock clock,
                          NexoraProperties properties,
                          com.nexora.platform.config.EffectiveLimits effectiveLimits,
                          com.nexora.platform.pagination.SignedCursor cursors,
                          com.nexora.platform.security.LinkGuard linkGuard,
                          com.nexora.socialgraph.api.InteractionLimits interactionLimits,
                          com.nexora.socialgraph.api.MutedKeywords mutedKeywords) {
        this(comments, controls, postAccess, privacy, readerGate, accounts, reactions, rateLimiter, events,
                clock, properties, effectiveLimits, cursors, linkGuard, interactionLimits, mutedKeywords,
                CommentGifSupport.textOnlyFixture());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public CommentService(CommentRepository comments,
                          CommentControlRepository controls,
                          PostAccess postAccess,
                          PrivacyDecisionService privacy,
                          CommentReaderGate readerGate,
                          AccountDirectory accounts,
                          ViewerReactions reactions,
                          RateLimiter rateLimiter,
                          DomainEventPublisher events,
                          Clock clock,
                          NexoraProperties properties,
                          com.nexora.platform.config.EffectiveLimits effectiveLimits,
                          com.nexora.platform.pagination.SignedCursor cursors,
                          com.nexora.platform.security.LinkGuard linkGuard,
                          com.nexora.socialgraph.api.InteractionLimits interactionLimits,
                          com.nexora.socialgraph.api.MutedKeywords mutedKeywords,
                          CommentGifSupport gifSupport) {
        this.gifSupport = gifSupport;
        this.interactionLimits = interactionLimits;
        this.mutedKeywords = mutedKeywords;
        this.linkGuard = linkGuard;
        this.cursors = cursors;
        this.comments = comments;
        this.controls = controls;
        this.postAccess = postAccess;
        this.privacy = privacy;
        this.readerGate = readerGate;
        this.accounts = accounts;
        this.reactions = reactions;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.clock = clock;
        this.effectiveLimits = effectiveLimits;
    }

    // ------------------------------------------------------------------ create

    /**
     * Adds a comment or a reply.
     *
     * @param parentCommentId null for a top-level comment
     * @throws NexoraException {@code POST_NOT_FOUND}, {@code COMMENT_NOT_PERMITTED},
     *         {@code COMMENT_NOT_FOUND} for a bad parent, or {@code VALIDATION_FAILED}
     */
    @Transactional
    public CommentView create(NexoraPrincipal actor, UUID postId, UUID parentCommentId, String body) {
        return create(actor, postId, parentCommentId, body, null);
    }

    @Transactional
    public CommentView create(NexoraPrincipal actor, UUID postId, UUID parentCommentId, String body, UUID gifMediaId) {
        gifSupport.requireEnabled(gifMediaId);
        rateLimiter.consumeOrThrow(RateLimitPolicy.COMMENT_CREATE, RateLimiter.userKey(actor.userId()));

        String text = normalise(body);
        if ((text == null || text.isBlank()) && gifMediaId == null) {
            throw NexoraException.validation("body", "REQUIRED", "Write something first.");
        }
        if (text == null) text = "";
        if (LinearScanner.codePointLength(text) > limits().commentBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Comments can be up to %d characters.".formatted(limits().commentBodyMaxChars()));
        }
        // BLOCKED domains refuse the write (LINK_BLOCKED); SUSPICIOUS ones are recorded as a signal and allowed.
        linkGuard.check(text, "comment", actor.userId());

        // Serialize state/content changes and account erasure on this post, before any managed comment writes.
        lockPostMutation(actor, postId);

        // Gate 1: the post itself, read afresh after the write lock.
        PostAccess.PostFacts post = postAccess.resolveForActor(actor, postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));

        boolean isPostAuthor = post.authorId().equals(actor.userId());
        Instant now = clock.instant();

        if (!isPostAuthor) {
            long recent = comments.countByActorOnPostSince(
                    postId, actor.userId(), now.minus(PILE_ON_WINDOW));
            if (recent >= PILE_ON_LIMIT) {
                // Twenty comments on one person's post in an hour is not a conversation. Distinct from
                // the global limiter, which a determined single-target campaign never reaches.
                log.info("Comment refused: {} has posted {} comments on {} within {}",
                        actor.userId(), recent, postId, PILE_ON_WINDOW);
                throw NexoraException.rateLimited(PILE_ON_WINDOW.toSeconds());
            }
        }

        Relationship relationship = privacy.relationshipFor(actor, post.authorId());
        CommentControlEntity control = controlsFor(post.authorId());

        // Gate 2 and 3, skipped for the post author on their own post: an author is never locked out of
        // their own thread by their own settings.
        if (!isPostAuthor) {
            requireReplyScopeAllows(actor, post, relationship);
            requireControlsAllow(control, relationship);
        }

        CommentEntity parent = null;
        if (parentCommentId != null) {
            CommentReaderGate.Resolved resolvedParent = readerGate.resolveOnPost(actor, post, parentCommentId)
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
            parent = resolvedParent.comment();

            if (parent.getDepth() + 1 > Math.min(CommentEntity.MAX_DEPTH, limits().commentMaxDepth())) {
                // Preserve the depth clamp, but never fall back to an ancestor that bypassed reader visibility.
                parent = resolvedParent.parent() == null ? parent : resolvedParent.parent();
            }
        }

        // A comment held for review is stored and shown to its author — labelled when the post author's controls
        // held it, and silently (rendered as published) when a restriction or an interaction limit did.
        CommentEntity.HeldReason held = isPostAuthor
                ? null
                : holdReason(post, actor.userId(), control, relationship, text);
        CommentEntity.State state = held == null ? CommentEntity.State.PUBLISHED : CommentEntity.State.HELD;

        Instant createdAt = persistedTimestamp(now);
        CommentEntity comment = parent == null
                ? CommentEntity.topLevel(Uuid7.generate(), postId, actor.userId(), text, held, createdAt)
                : CommentEntity.reply(Uuid7.generate(), parent, actor.userId(), text, held, createdAt);

        if (gifMediaId != null) {
            gifSupport.claim(actor.userId(), comment.getId(), gifMediaId);
            comment.attachClaimedGif(gifMediaId);
        }
        comments.save(comment);
        if (held == CommentEntity.HeldReason.CONTROLS) {
            events.publish(new com.nexora.comments.api.CommentEvents.CommentHeldForReview(
                    Uuid7.generate(), comment.getId(), postId, post.authorId(), actor.userId(), now));
        }

        // Counters move only for published comments. A held comment that is never approved must not have
        // inflated the post's count in the meantime.
        if (state == CommentEntity.State.PUBLISHED) {
            postAccess.adjustCommentCount(postId, +1);
            adjustParentReplyCount(comment, +1);
        }

        // Only a published comment is announced. Notifying on a held comment would defeat hold-for-review
        // entirely: the point is that the post author decides whether it appears, and a notification has
        // already put it in front of them and everybody mentioned.
        if (state == CommentEntity.State.PUBLISHED) {
            events.publish(new CommentCreated(
                    Uuid7.generate(),
                    comment.getId(),
                    postId,
                    post.authorId(),
                    actor.userId(),
                    parent == null ? null : parent.getAuthorId(),
                    List.of(),
                    comment.getCreatedAt(),
                    now));
        }

        log.info("Comment {} on post {} by {} ({})",
                comment.getId(), postId, actor.userId(), state);
        CommentView receipt = viewOf(actor, comment, post.authorId(), null, List.of());
        if (gifMediaId != null && receipt.gif() == null) {
            // An exact unusable attachment must not leave an empty or silently stripped comment committed.
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE, "GIF comment could not be confirmed.");
        }
        return receipt;
    }

    // ------------------------------------------------------------------ read

    /**
     * Top-level comments with their replies, paged by the legacy {@code after} timestamp.
     *
     * <p>Kept exactly as it was for clients already in the field that page with {@code ?after=}: pinned first on
     * the first page, then oldest first. New clients page with {@link #thread(NexoraPrincipal, UUID,
     * com.nexora.comments.api.CommentSort, String, int)} and its opaque cursor, which is the form that can express
     * the other orders.
     */
    @Transactional(readOnly = true)
    public List<CommentView> thread(NexoraPrincipal viewer, UUID postId, Instant after, int limit) {
        return thread(viewer, postId, after, limit, false);
    }

    /** As {@link #thread(NexoraPrincipal, UUID, Instant, int)}, optionally revealing muted-keyword bodies. */
    @Transactional(readOnly = true)
    public List<CommentView> thread(NexoraPrincipal viewer, UUID postId, Instant after, int limit,
                                    boolean showMuted) {
        PostAccess.PostFacts post = postAccess.resolveForActor(viewer, postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        consumeThreadBudget(viewer);

        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        return render(viewer, post, comments.findTopLevel(postId, after, Limit.of(capped)), showMuted);
    }

    /**
     * A page of a thread in the requested order, with an opaque cursor for the next page.
     *
     * <h2>Pinned first, once</h2>
     * The first page of every order leads with the pinned comment, and no later page repeats it: every keyset
     * query excludes pinned roots. A pin is the author's explicit instruction, so it is not something a score or a
     * timestamp can outrank.
     *
     * <h2>The cursor</h2>
     * Signed and bound to this viewer, this post and this order ({@link com.nexora.platform.pagination.SignedCursor}),
     * so a cursor for {@code NEWEST} cannot be replayed against {@code MOST_LIKED} and silently return an
     * inconsistent page. It is derived from the last row <em>fetched</em>, not the last row shown: rows withheld
     * from this viewer (another person's held comment, a removed one, a blocked author's) still advance the
     * cursor, so a page can be short and is never re-served.
     *
     * <h2>{@code RELEVANT} is a bounded ranking</h2>
     * It scores the {@link #RELEVANT_CANDIDATES} newest and the same number of most-liked roots — the union, so a
     * thread's stars and its fresh arrivals are both in play — and pages through that ranked set. The reference
     * time is fixed when the first page is served and travels in the cursor, so the recency half of the score does
     * not drift as the reader scrolls. The engagement half is re-read on every page: a root whose reactions or
     * replies change between two page loads can move across the cursor and be served twice or not at all, and a
     * root that enters or leaves the candidate window between pages likewise. That is accepted for a ranked view —
     * the alternative is freezing the whole ranked set server-side per reader. {@code MOST_LIKED} has the same
     * property for the same reason (its key is a live count). A thread larger than the candidate set is fully and
     * stably reachable through {@code NEWEST} or {@code OLDEST}; relevance past the top few hundred roots is not a
     * meaningful distinction.
     *
     * @param cursor null for the first page
     * @throws NexoraException {@code POST_NOT_FOUND}, {@code INVALID_CURSOR}
     */
    @Transactional(readOnly = true)
    public ThreadPage thread(NexoraPrincipal viewer, UUID postId, com.nexora.comments.api.CommentSort sort,
                             String cursor, int limit) {
        return thread(viewer, postId, sort, cursor, limit, false);
    }

    /**
     * As {@link #thread(NexoraPrincipal, UUID, com.nexora.comments.api.CommentSort, String, int)}.
     *
     * @param showMuted include the bodies of comments collapsed by the viewer's muted keywords (still flagged
     *                  {@code collapsed}), for a client's "show anyway"
     */
    @Transactional(readOnly = true)
    public ThreadPage thread(NexoraPrincipal viewer, UUID postId, com.nexora.comments.api.CommentSort sort,
                             String cursor, int limit, boolean showMuted) {
        PostAccess.PostFacts post = postAccess.resolveForActor(viewer, postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        consumeThreadBudget(viewer);

        com.nexora.comments.api.CommentSort order = sort == null
                ? com.nexora.comments.api.CommentSort.OLDEST
                : sort;
        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash(postId, order.name());

        Optional<com.nexora.platform.pagination.Cursor> after =
                cursors.decode(cursor, viewerId, THREAD_ENDPOINT, filter);

        List<CommentEntity> roots = new ArrayList<>(capped + 2);
        if (after.isEmpty()) {
            comments.findPinned(postId).stream()
                    .filter(comment -> comment.getDepth() == 0)
                    .forEach(roots::add);
        }

        String nextKey;
        UUID nextId;
        if (order == com.nexora.comments.api.CommentSort.RELEVANT) {
            Instant reference = after
                    .map(c -> com.nexora.platform.pagination.CursorKeys.instant(
                            com.nexora.platform.pagination.CursorKeys.split(c.sortKey(), 2)[0]))
                    .orElseGet(clock::instant);
            List<Scored> ranked = rankRelevant(postId, post.authorId(), reference);
            if (after.isPresent()) {
                String[] key = com.nexora.platform.pagination.CursorKeys.split(after.get().sortKey(), 2);
                double lastScore = com.nexora.platform.pagination.CursorKeys.decimal(key[1]);
                UUID lastId = after.get().lastId();
                ranked = ranked.stream()
                        .filter(scored -> scored.score() < lastScore
                                || (scored.score() == lastScore
                                && scored.comment().getId().compareTo(lastId) < 0))
                        .toList();
            }
            boolean more = ranked.size() > capped;
            List<Scored> page = more ? ranked.subList(0, capped) : ranked;
            page.forEach(scored -> roots.add(scored.comment()));
            Scored last = more ? page.get(page.size() - 1) : null;
            nextKey = last == null ? null : com.nexora.platform.pagination.CursorKeys.join(
                    reference.toString(), Double.toString(last.score()));
            nextId = last == null ? null : last.comment().getId();
        } else {
            List<CommentEntity> fetched = keysetPage(postId, order, after, capped + 1);
            boolean more = fetched.size() > capped;
            List<CommentEntity> page = more ? fetched.subList(0, capped) : fetched;
            roots.addAll(page);
            CommentEntity last = more ? page.get(page.size() - 1) : null;
            nextKey = last == null ? null : keyOf(order, last);
            nextId = last == null ? null : last.getId();
        }

        String next = nextKey == null ? null : cursors.encode(new com.nexora.platform.pagination.Cursor(
                nextKey, nextId, viewerId, THREAD_ENDPOINT, filter, clock.instant()));
        return new ThreadPage(render(viewer, post, roots, showMuted), next);
    }

    /**
     * The per-reader thread budget ({@link RateLimitPolicy#READ_BUDGET_COMMENT_THREADS}). Charged after the post
     * gate, so a probe of an invisible post costs nothing and learns nothing more than the 404 already says.
     */
    private void consumeThreadBudget(NexoraPrincipal viewer) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_COMMENT_THREADS,
                viewer == null || viewer.isAnonymous()
                        ? RateLimiter.accountKey("anonymous")
                        : RateLimiter.userKey(viewer.userId()));
    }

    /** One page of roots for the three orders a database index can serve directly. */
    private List<CommentEntity> keysetPage(UUID postId, com.nexora.comments.api.CommentSort order,
                                           Optional<com.nexora.platform.pagination.Cursor> after, int fetch) {
        Limit limit = Limit.of(fetch);
        if (after.isEmpty()) {
            return switch (order) {
                case NEWEST -> comments.findRootsNewestFirst(postId, limit);
                case MOST_LIKED -> comments.findRootsMostLikedFirst(postId, limit);
                default -> comments.findRootsOldestFirst(postId, limit);
            };
        }
        com.nexora.platform.pagination.Cursor cursor = after.get();
        return switch (order) {
            case NEWEST -> comments.findRootsNewestAfter(postId,
                    com.nexora.platform.pagination.CursorKeys.instant(cursor.sortKey()), cursor.lastId(), limit);
            case MOST_LIKED -> {
                String[] key = com.nexora.platform.pagination.CursorKeys.split(cursor.sortKey(), 2);
                yield comments.findRootsMostLikedAfter(postId,
                        (int) com.nexora.platform.pagination.CursorKeys.number(key[0]),
                        com.nexora.platform.pagination.CursorKeys.instant(key[1]), cursor.lastId(), limit);
            }
            default -> comments.findRootsOldestAfter(postId,
                    com.nexora.platform.pagination.CursorKeys.instant(cursor.sortKey()), cursor.lastId(), limit);
        };
    }

    private static String keyOf(com.nexora.comments.api.CommentSort order, CommentEntity last) {
        return order == com.nexora.comments.api.CommentSort.MOST_LIKED
                ? com.nexora.platform.pagination.CursorKeys.join(
                        last.getReactionCount(), last.getCreatedAt().toString())
                : last.getCreatedAt().toString();
    }

    /**
     * The {@code RELEVANT} ranking over the bounded candidate set, highest first.
     *
     * <p>Three queries whatever the thread size: newest candidates, most-liked candidates, and which of them the
     * post author replied under. Ties break on id, descending, so the order is total and a cursor can resume it.
     */
    private List<Scored> rankRelevant(UUID postId, UUID postAuthorId, Instant reference) {
        Map<UUID, CommentEntity> candidates = new java.util.LinkedHashMap<>();
        comments.findRootsNewestFirst(postId, Limit.of(RELEVANT_CANDIDATES))
                .forEach(comment -> candidates.putIfAbsent(comment.getId(), comment));
        comments.findRootsMostLikedFirst(postId, Limit.of(RELEVANT_CANDIDATES))
                .forEach(comment -> candidates.putIfAbsent(comment.getId(), comment));
        if (candidates.isEmpty()) {
            return List.of();
        }
        Set<UUID> repliedTo = new java.util.HashSet<>(
                comments.findRootsRepliedToBy(candidates.keySet(), postAuthorId));

        List<Scored> scored = new ArrayList<>(candidates.size());
        for (CommentEntity comment : candidates.values()) {
            scored.add(new Scored(comment, CommentRelevance.score(
                    comment.getReactionCount(),
                    comment.getReplyCount(),
                    comment.getCreatedAt(),
                    reference,
                    comment.getAuthorId().equals(postAuthorId),
                    repliedTo.contains(comment.getId()))));
        }
        scored.sort((a, b) -> {
            int byScore = Double.compare(b.score(), a.score());
            return byScore != 0 ? byScore : b.comment().getId().compareTo(a.comment().getId());
        });
        return scored;
    }

    private record Scored(CommentEntity comment, double score) {
    }

    /**
     * One page of a thread.
     *
     * @param nextCursor opaque; pass back as {@code cursor}. Null at the end of the thread — the only end signal,
     *                   because a page can be shorter than asked when rows are withheld from this viewer
     */
    public record ThreadPage(List<CommentView> items, String nextCursor) {
    }

    /**
     * Renders candidate roots with their replies.
     *
     * <p>Two queries for the whole page regardless of thread count: the roots (already fetched by the caller),
     * then every reply for those roots at once. Loading replies per root is the N+1 that makes a comment section
     * slow on exactly the posts where it matters most.
     */
    private List<CommentView> render(NexoraPrincipal viewer, PostAccess.PostFacts post,
                                     List<CommentEntity> fetchedRoots, boolean showMuted) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();

        List<CommentEntity> candidateRoots = fetchedRoots.stream()
                .filter(comment -> comment.isVisibleTo(viewerId))
                .toList();
        if (candidateRoots.isEmpty()) {
            return List.of();
        }

        Set<UUID> candidateRootIds = candidateRoots.stream()
                .map(CommentEntity::getId)
                .collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new));

        List<CommentEntity> candidateReplies = comments.findRepliesForRoots(candidateRootIds).stream()
                .filter(reply -> reply.isVisibleTo(viewerId))
                .toList();

        List<CommentEntity> candidates = new ArrayList<>(candidateRoots);
        candidates.addAll(candidateReplies);
        Set<UUID> visible = readerGate.visibleAmong(viewer, post.postId(), candidates);

        List<CommentEntity> roots = candidateRoots.stream()
                .filter(comment -> visible.contains(comment.getId()))
                .toList();
        if (roots.isEmpty()) {
            return List.of();
        }

        Map<UUID, List<CommentEntity>> repliesByRoot = candidateReplies.stream()
                .filter(reply -> visible.contains(reply.getId()))
                .collect(java.util.stream.Collectors.groupingBy(CommentEntity::getRootCommentId));

        // Author hydration and the viewer's own reactions, both batched.
        Set<UUID> authorIds = new LinkedHashSet<>();
        Set<UUID> commentIds = new LinkedHashSet<>();
        for (CommentEntity root : roots) {
            authorIds.add(root.getAuthorId());
            commentIds.add(root.getId());
            for (CommentEntity reply : repliesByRoot.getOrDefault(root.getId(), List.of())) {
                authorIds.add(reply.getAuthorId());
                commentIds.add(reply.getId());
            }
        }

        Map<UUID, AccountDirectory.Account> authors = accounts.findAllById(authorIds).stream()
                .collect(java.util.stream.Collectors.toMap(
                        AccountDirectory.Account::userId, account -> account));
        Map<UUID, String> ownReactions =
                reactions.ownReactionsAmong(viewerId, ReactionTarget.COMMENT, commentIds);

        // The viewer's muted keywords, compiled once for the page. Collapsing rather than dropping: a muted root
        // keeps its replies, each of which is judged on its own words, and the thread's shape stays honest.
        com.nexora.socialgraph.api.MutedKeywordMatcher muted = viewerId == null
                ? com.nexora.socialgraph.api.MutedKeywordMatcher.NONE
                : mutedKeywords.matcherFor(viewerId, com.nexora.socialgraph.api.MutedKeywords.Surface.CONTENT);
        List<CommentEntity> gifCandidates = candidates.stream()
                .filter(c -> visible.contains(c.getId()))
                .filter(c -> showMuted || java.util.Objects.equals(viewerId, c.getAuthorId())
                        || !muted.matches(c.getBody()))
                .toList();
        Projection projection = new Projection(ownReactions, muted, showMuted, gifsFor(viewer, gifCandidates));

        List<CommentView> views = new ArrayList<>(roots.size());
        for (CommentEntity root : roots) {
            List<CommentView> replies = repliesByRoot.getOrDefault(root.getId(), List.of()).stream()
                    .map(reply -> viewOf(viewer, reply, post.authorId(),
                            authors.get(reply.getAuthorId()), List.of(), projection))
                    .toList();
            views.add(viewOf(viewer, root, post.authorId(),
                    authors.get(root.getAuthorId()), replies, projection));
        }
        return List.copyOf(views);
    }

    /**
     * The post author's approval queue.
     *
     * <p>Only the post author sees this. A held comment is between the commenter and the author; nobody else
     * needs to know it exists.
     */
    @Transactional(readOnly = true)
    public List<CommentView> heldForReview(NexoraPrincipal actor, UUID postId) {
        PostAccess.PostFacts post = postAccess.resolveForActor(actor, postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        requirePostAuthor(actor, post);

        List<CommentEntity> held = comments.findHeld(postId, Limit.of(THREAD_PAGE));
        Projection projection = plainWithGifs(actor, held);
        return held.stream().map(comment -> viewOf(actor, comment, post.authorId(), null, List.of(), projection))
                .toList();
    }

    // ------------------------------------------------------------------ CommentAccess

    /** Ordinary reader gate: all inaccessible targets produce the same empty result. */
    @Override
    @Transactional(readOnly = true)
    public java.util.Optional<CommentFacts> resolveForReader(NexoraPrincipal reader, UUID commentId) {
        return readerGate.resolve(reader, commentId).map(resolved -> new CommentFacts(
                resolved.comment().getId(), resolved.comment().getPostId(),
                resolved.comment().getAuthorId(), resolved.post().authorId(),
                resolved.parent() == null ? null : resolved.parent().getAuthorId()));
    }

    /** Approves a held comment. Only the post author. */
    @Transactional
    public CommentView approve(NexoraPrincipal actor, UUID commentId) {
        CommentEntity comment = lockCommentMutation(actor, commentId);
        PostAccess.PostFacts post = postAccess.resolveForActor(actor, comment.getPostId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
        requirePostAuthor(actor, post);

        if (comment.getState() == CommentEntity.State.HELD) {
            comment.approve();
            comments.save(comment);
            // Now counted, having deliberately not been counted while held.
            postAccess.adjustCommentCount(comment.getPostId(), +1);
            adjustParentReplyCount(comment, +1);
            log.info("Comment {} approved by post author {}", commentId, actor.userId());
        }
        return viewOf(actor, comment, post.authorId(), null, List.of());
    }

    /**
     * Edits a comment's body, within the edit window. Only the comment's own author.
     *
     * <h2>Why there is a window at all</h2>
     * {@code comments_comment.edited_at} has existed since the module was built and nothing ever set it, so there
     * was no edit endpoint and a typo was permanent — which pushes people towards delete-and-repost, and that
     * loses every reply underneath. The window is what makes editing safe to offer: without a bound, somebody can
     * write something agreeable, collect replies agreeing with it, and then rewrite it into something the repliers
     * never endorsed. The replies stay attached and now look like support for the new text.
     *
     * <p>{@code nexora.limits.comment-edit-window} is the bound, and {@code GET /meta/config} already publishes it
     * as {@code commentEditWindowSeconds} so a client can hide the control rather than offer a refusal.
     *
     * <h2>The comment is re-screened, not waved through</h2>
     * An edit runs through {@link #shouldHold} again with the post author's current controls. Skipping that would
     * make the editor the one hole in the keyword and hold-for-review policy: write something innocuous, pass the
     * gate, then edit in what the gate exists to catch. So an edit can move a published comment back to
     * {@code HELD}, and when it does the post's comment count comes back down — the same bookkeeping
     * {@link #hide} does, for the same reason.
     *
     * <p>Deliberately <b>not</b> available to the post author. They can hide or delete a comment on their own
     * post, and neither puts words in somebody else's mouth.
     *
     * @throws NexoraException {@code COMMENT_NOT_FOUND} when it is absent, deleted, or authored by somebody else
     *         — the three indistinguishable, so a comment id cannot be probed for its author;
     *         {@code COMMENT_EDIT_WINDOW_PASSED} when the window has closed
     */
    @Transactional
    public CommentView edit(NexoraPrincipal actor, UUID commentId, String body) {
        CommentEntity comment = lockCommentMutation(actor, commentId);

        if (!comment.getAuthorId().equals(actor.userId())) {
            throw NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND);
        }

        Instant now = clock.instant();
        if (!comment.withinEditWindow(now, limits().commentEditWindow())) {
            throw new NexoraException(ErrorCode.COMMENT_EDIT_WINDOW_PASSED);
        }

        // Same limiter bucket as creating one. An edit is a write of comment text and costs the same to screen,
        // so a separate allowance would make the edit route the cheap way to flood.
        rateLimiter.consumeOrThrow(RateLimitPolicy.COMMENT_CREATE, RateLimiter.userKey(actor.userId()));

        // The same two checks create() applies, in the same order and with the same messages. Duplicated
        // deliberately rather than extracted: they are three lines, and a shared helper taking a body and
        // returning a normalised body reads as a formatting utility, which is how a length check gets dropped
        // from one of two call sites.
        String text = normalise(body);
        if (text == null || text.isBlank()) {
            throw NexoraException.validation("body", "REQUIRED", "Write something first.");
        }
        if (LinearScanner.codePointLength(text) > limits().commentBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Comments can be up to %d characters.".formatted(limits().commentBodyMaxChars()));
        }
        // BLOCKED domains refuse the write (LINK_BLOCKED); SUSPICIOUS ones are recorded as a signal and allowed.
        linkGuard.check(text, "comment", actor.userId());

        // Resolved through the ordinary gate, so an edit is refused once the post becomes invisible to its own
        // commenter — a post whose audience narrowed, or whose author blocked them since. Without this, a comment
        // on a post its writer can no longer reach would still be editable by them.
        PostAccess.PostFacts post = postAccess.resolveForActor(actor, comment.getPostId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));

        boolean isPostAuthor = post.authorId().equals(actor.userId());
        CommentControlEntity control = controlsFor(post.authorId());
        Relationship relationship = privacy.relationshipFor(actor, post.authorId());

        boolean wasPublished = comment.isPublished();
        comment.edit(text, persistedTimestamp(now));

        // Re-screened, and skipped for an author editing a comment on their own post — the same exemption
        // create() makes, for the same reason: nobody is held by their own settings in their own thread.
        CommentEntity.HeldReason reheld = wasPublished && !isPostAuthor
                ? holdReason(post, actor.userId(), control, relationship, text)
                : null;
        if (reheld != null) {
            comment.hold(reheld);
            postAccess.adjustCommentCount(comment.getPostId(), -1);
            adjustParentReplyCount(comment, -1);
            if (reheld == CommentEntity.HeldReason.CONTROLS) {
                events.publish(new com.nexora.comments.api.CommentEvents.CommentHeldForReview(
                        Uuid7.generate(), comment.getId(), comment.getPostId(), post.authorId(),
                        actor.userId(), now));
            }
            log.info("Comment {} edited by {} and re-held ({})", commentId, actor.userId(), reheld);
        } else {
            log.info("Comment {} edited by {}", commentId, actor.userId());
        }

        comments.save(comment);

        // No event. A CommentCreated for an edit would re-notify the post author and every mentioned account,
        // which turns editing into a way to ping somebody repeatedly. Mentions added by an edit are therefore
        // not notified either, and that is the deliberate trade: the alternative is a harassment vector.
        return viewOf(actor, comment, post.authorId(), null, List.of());
    }

    /**
     * Pins a comment to the top of the thread, or unpins it. Only the post author.
     *
     * <p>{@code comments_comment.pinned_at} has ordered the thread since the module was built — the repository's
     * {@code ORDER BY c.pinnedAt DESC NULLS LAST} has always read it — and nothing ever set it. So the ordering
     * clause was live and the column was permanently null.
     *
     * <h2>One pin per post</h2>
     * Pinning a second comment unpins the first, rather than refusing. A cap enforced by refusal makes the author
     * find and unpin the old one first, and "pinned" is a position rather than a badge: two comments at the top is
     * not a stronger version of one comment at the top. Enforced here rather than by a unique index, because the
     * partial index it would need is on a mutable column and the failure mode of losing the race is a confusing
     * conflict rather than a wrong pin.
     *
     * <p>A {@code HELD} or {@code HIDDEN} comment cannot be pinned. Both are invisible to readers, so pinning one
     * would put an empty slot at the top of the thread for everyone except its author.
     */
    @Transactional
    public CommentView pin(NexoraPrincipal actor, UUID commentId, boolean pinned) {
        CommentEntity comment = lockCommentMutation(actor, commentId);
        PostAccess.PostFacts post = postAccess.resolveForActor(actor, comment.getPostId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
        requirePostAuthor(actor, post);

        Instant now = clock.instant();

        if (!pinned) {
            comment.unpin();
            comments.save(comment);
            log.info("Comment {} unpinned by post author {}", commentId, actor.userId());
            return viewOf(actor, comment, post.authorId(), null, List.of());
        }

        if (!comment.isPublished()) {
            // Not a 404: the author can see this comment, so pretending it is absent would be confusing rather
            // than protective. CONFLICT says what it is — the comment is in a state that cannot be pinned.
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        for (CommentEntity previouslyPinned : comments.findPinned(comment.getPostId())) {
            if (!previouslyPinned.getId().equals(commentId)) {
                previouslyPinned.unpin();
                comments.save(previouslyPinned);
            }
        }

        comment.pin(now);
        comments.save(comment);
        log.info("Comment {} pinned by post author {}", commentId, actor.userId());
        return viewOf(actor, comment, post.authorId(), null, List.of());
    }

    /**
     * Hides a comment. Only the post author.
     *
     * <p>The commenter is not notified and still sees their own comment. Telling them would turn a
     * de-escalation into an escalation, which is the opposite of what the control is for.
     */
    @Transactional
    public void hide(NexoraPrincipal actor, UUID commentId) {
        CommentEntity comment = lockCommentMutation(actor, commentId);
        PostAccess.PostFacts post = postAccess.resolveForActor(actor, comment.getPostId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
        requirePostAuthor(actor, post);

        if (comment.isPublished()) {
            comment.hide(clock.instant());
            comments.save(comment);
            postAccess.adjustCommentCount(comment.getPostId(), -1);
            adjustParentReplyCount(comment, -1);
            log.info("Comment {} hidden by post author {}", commentId, actor.userId());
        }
    }

    /**
     * Deletes a comment.
     *
     * <p>Permitted for the comment's own author and for the post author. The post author needs it because
     * their post is their space; the comment author needs it because their words are theirs. Nobody else.
     */
    @Transactional
    public void delete(NexoraPrincipal actor, UUID commentId) {
        CommentEntity comment = lockCommentMutation(actor, commentId);

        boolean isCommentAuthor = comment.getAuthorId().equals(actor.userId());
        boolean isPostAuthor = postAccess.resolveForActor(actor, comment.getPostId())
                .map(post -> post.authorId().equals(actor.userId()))
                .orElse(false);

        if (!isCommentAuthor && !isPostAuthor) {
            // 404 rather than 403: confirming the comment exists but belongs to someone else is a
            // disclosure, and comment ids are enumerable enough for that to matter.
            throw NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND);
        }

        boolean wasPublished = comment.isPublished();
        Instant deletedAt = clock.instant();
        comment.softDelete(deletedAt);
        if (comment.getGifMediaId() != null) {
            gifSupport.release(comment.getAuthorId(), comment.getId(), comment.getGifMediaId());
        }
        comments.save(comment);
        events.publish(new com.nexora.comments.api.CommentEvents.CommentDeleted(
                Uuid7.generate(), comment.getId(), comment.getPostId(), comment.getAuthorId(), actor.userId(),
                wasPublished, deletedAt));

        if (wasPublished) {
            postAccess.adjustCommentCount(comment.getPostId(), -1);
            adjustParentReplyCount(comment, -1);
        }
        log.info("Comment {} deleted by {} (post author: {})",
                commentId, actor.userId(), isPostAuthor && !isCommentAuthor);
    }

    /** Keep the existing live published direct-child aggregate, not a viewer-specific visibility count. */
    private void adjustParentReplyCount(CommentEntity comment, int delta) {
        if (comment.getParentCommentId() != null) {
            comments.adjustReplyCount(comment.getPostId(), comment.getParentCommentId(), delta);
        }
    }

    // ------------------------------------------------------------------ controls

    @Transactional(readOnly = true)
    public CommentControlEntity ownControls(NexoraPrincipal actor) {
        return controlsFor(actor.userId());
    }

    @Transactional
    public CommentControlEntity updateControls(NexoraPrincipal actor, PrivacyLevel whoCanComment,
                                               PrivacyLevel holdFrom, String[] keywords) {
        // First writes contend on the unique owner row; sparse updates wait for the committed current
        // preference snapshot rather than replacing fields another device just changed.
        controls.ensureRow(actor.userId());
        CommentControlEntity control = controls.findForUpdate(actor.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE));
        control.update(whoCanComment, holdFrom, keywords);
        controls.save(control);
        log.info("Comment controls updated for {}", actor.userId());
        return control;
    }

    /**
     * All comment state/content writers share the post advisory lock with account erasure. The current account
     * state is checked on the primary after waiting, before any content mutation or post-counter adjustment.
     */
    private void lockPostMutation(NexoraPrincipal actor, UUID postId) {
        comments.lockPostWrites(postId);
        var state = accounts.lockStateForSecurityChange(actor.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        if (!state.canAuthenticate()) throw new NexoraException(ErrorCode.SESSION_REVOKED);
        if (!state.canWrite()) throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
    }

    private CommentEntity lockCommentMutation(NexoraPrincipal actor, UUID commentId) {
        UUID postId = comments.findLivePostId(commentId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
        lockPostMutation(actor, postId);
        return comments.findLive(commentId)
                .filter(comment -> postId.equals(comment.getPostId()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
    }

    // ------------------------------------------------------------------ gates

    /** Gate 2: the post's compose-time reply scope. */
    private void requireReplyScopeAllows(NexoraPrincipal actor, PostAccess.PostFacts post,
                                         Relationship relationship) {
        boolean allowed = switch (post.replySettings()) {
            case EVERYONE -> true;
            case FOLLOWERS -> relationship.viewerFollowsTarget();
            case FRIENDS -> relationship.friends();
            case MENTIONED -> postAccess.isMentioned(post.postId(), actor.userId());
            case NO_ONE -> false;
        };
        if (!allowed) {
            log.debug("Comment refused on {}: reply scope {} not satisfied",
                    post.postId(), post.replySettings());
            throw new NexoraException(ErrorCode.COMMENT_NOT_PERMITTED);
        }
    }

    /** Gate 3: the author's standing controls. */
    private void requireControlsAllow(CommentControlEntity control, Relationship relationship) {
        if (!control.getWhoCanComment().satisfiedBy(relationship)) {
            log.debug("Comment refused: whoCanComment {} not satisfied", control.getWhoCanComment());
            throw new NexoraException(ErrorCode.COMMENT_NOT_PERMITTED);
        }
    }

    /**
     * Whether to hold this comment for review.
     *
     * <p>Held when the commenter falls outside the author's trusted circle, or when the body trips a blocked
     * keyword. Note the inversion in the setting's meaning: {@code holdForReviewFrom} names who is
     * <em>trusted</em>, so failing that test is what causes a hold.
     */
    private boolean shouldHold(CommentControlEntity control, Relationship relationship, String body) {
        if (control.tripsKeyword(body)) {
            return true;
        }
        PrivacyLevel trusted = control.getHoldForReviewFrom();
        if (trusted == PrivacyLevel.NO_ONE) {
            // Nobody is held. The default.
            return false;
        }
        return !trusted.satisfiedBy(relationship);
    }

    /**
     * Whether, and why, a non-author's comment is held.
     *
     * <p>In order: the post author restricts the commenter; the post author's interaction limits cover them; the
     * post author's own hold-for-review and keyword controls. The first two are silent holds — see
     * {@link CommentEntity.HeldReason} — and win over the third, so a restricted commenter's comment never shows
     * them a "pending review" label that their unrestricted friends would not see.
     */
    private CommentEntity.HeldReason holdReason(PostAccess.PostFacts post, UUID commenterId,
                                                CommentControlEntity control, Relationship relationship,
                                                String body) {
        if (relationship.targetRestrictsViewer()) {
            return CommentEntity.HeldReason.RESTRICTED;
        }
        if (interactionLimits.limits(post.authorId(), commenterId,
                com.nexora.socialgraph.api.InteractionLimits.Surface.COMMENTS)) {
            return CommentEntity.HeldReason.LIMITED;
        }
        return shouldHold(control, relationship, body) ? CommentEntity.HeldReason.CONTROLS : null;
    }

    private CommentControlEntity controlsFor(UUID userId) {
        return controls.findById(userId).orElseGet(() -> CommentControlEntity.defaults(userId));
    }

    private static void requirePostAuthor(NexoraPrincipal actor, PostAccess.PostFacts post) {
        if (!post.authorId().equals(actor.userId())) {
            throw NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND);
        }
    }

    // ------------------------------------------------------------------ projection

    private CommentView viewOf(NexoraPrincipal viewer, CommentEntity comment, UUID postAuthorId,
                               AccountDirectory.Account cachedAuthor, List<CommentView> replies) {
        return viewOf(viewer, comment, postAuthorId, cachedAuthor, replies, plainWithGifs(viewer, List.of(comment)));
    }

    private Map<UUID, com.nexora.media.api.MediaView> gifsFor(NexoraPrincipal viewer, List<CommentEntity> allowed) {
        Set<UUID> immediate = readerGate.immediateGifAmong(viewer, allowed);
        return gifSupport.render(allowed.stream()
                .filter(c -> immediate.contains(c.getId()) && c.getDeletedAt() == null)
                .map(c -> new com.nexora.media.api.MediaAccess.CommentGifRef(
                        c.getId(), c.getAuthorId(), c.getGifMediaId()))
                .toList());
    }

    private Projection plainWithGifs(NexoraPrincipal viewer, List<CommentEntity> allowed) {
        return new Projection(Map.of(), com.nexora.socialgraph.api.MutedKeywordMatcher.NONE, false,
                gifsFor(viewer, allowed));
    }

    /**
     * Per-page projection inputs.
     *
     * @param muted     the viewer's content-surface keyword matcher
     * @param showMuted whether collapsed comments keep their body
     */
    private record Projection(Map<UUID, String> ownReactions,
                              com.nexora.socialgraph.api.MutedKeywordMatcher muted, boolean showMuted,
                              Map<UUID, com.nexora.media.api.MediaView> gifs) { }

    private CommentView viewOf(NexoraPrincipal viewer, CommentEntity comment, UUID postAuthorId,
                               AccountDirectory.Account cachedAuthor, List<CommentView> replies,
                               Projection projection) {
        Map<UUID, String> ownReactions = projection.ownReactions();
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        boolean own = viewerId != null && viewerId.equals(comment.getAuthorId());
        // A silent hold or a post author's hide reads normally to the commenter. The post
        // author knows their own moderation action and privileged case snapshots keep the stored state.
        boolean silentToViewer = own && (comment.isSilentlyHeld()
                || (comment.getState() == CommentEntity.State.HIDDEN && !viewerId.equals(postAuthorId)));
        boolean collapsed = !own && projection.muted().matches(comment.getBody());

        AccountDirectory.Account author = cachedAuthor != null
                ? cachedAuthor
                : accounts.findById(comment.getAuthorId()).orElse(null);

        int maxDepth = Math.min(CommentEntity.MAX_DEPTH, limits().commentMaxDepth());
        boolean revealGif = comment.getGifMediaId() != null && (!collapsed || projection.showMuted());
        com.nexora.media.api.MediaView gif = revealGif ? projection.gifs().get(comment.getId()) : null;
        Boolean gifUnavailable = revealGif && gif == null ? Boolean.TRUE : null;

        return new CommentView(
                comment.getId(),
                comment.getPostId(),
                comment.getAuthorId(),
                author == null ? null : author.handle(),
                author == null ? null : author.displayName(),
                comment.getParentCommentId(),
                comment.getDepth(),
                collapsed && !projection.showMuted() ? null : comment.getBody(),
                comment.getReactionCount(),
                comment.getReplyCount(),
                ownReactions.get(comment.getId()),
                silentToViewer ? CommentEntity.State.PUBLISHED.name() : comment.getState().name(),
                own && comment.getState() == CommentEntity.State.HELD && !silentToViewer,
                comment.getPinnedAt() != null,
                viewerId != null && comment.getDepth() < maxDepth,
                own,
                viewerId != null && viewerId.equals(postAuthorId),
                comment.getEditedAt(),
                comment.getCreatedAt(),
                replies,
                collapsed,
                gif,
                gifUnavailable);
    }

    /**
     * PostgreSQL rounds persisted comment timestamps to microseconds. Use that same precision in the
     * initial receipt and created-event data, without rounding the clock used for timing decisions.
     */
    private static Instant persistedTimestamp(Instant time) {
        return time.plusNanos(500).truncatedTo(java.time.temporal.ChronoUnit.MICROS);
    }

    /**
     * Trims and collapses excess blank lines. Does not otherwise alter the text.
     *
     * <p>No Unicode normalisation and no zero-width stripping: those change what the person wrote, and
     * abuse-shaped Unicode is a moderation signal rather than something to silently rewrite.
     */
    private static String normalise(String body) {
        return body == null ? null : body.strip().replaceAll("\n{3,}", "\n\n");
    }

    /** The limits in effect now, runtime overrides applied ({@code PUT /api/v1/admin/config}). */
    private NexoraProperties.Limits limits() {
        return effectiveLimits.current();
    }
}
