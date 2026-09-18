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
import com.nexora.reactions.domain.ReactionService;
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
    /** Per-actor, per-post brake. Distinct from the global comment limiter; this is the pile-on brake. */
    private static final Duration PILE_ON_WINDOW = Duration.ofHours(1);
    private static final long PILE_ON_LIMIT = 20;

    private final CommentRepository comments;
    private final CommentControlRepository controls;
    private final PostAccess postAccess;
    private final PrivacyDecisionService privacy;
    /**
     * The moderation label stage, which this service had no idea existed.
     *
     * <p>Before this, a comment removed by a reviewer stayed visible to every reader: the read path checked the
     * post's gate and the comment's own {@code state}, and {@code state} is the <em>post author's</em> control,
     * not moderation's. See {@link CommentSafety} for what that cost.
     */
    private final CommentSafety safety;
    private final AccountDirectory accounts;
    private final ReactionService reactions;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final Clock clock;
    private final NexoraProperties.Limits limits;

    public CommentService(CommentRepository comments,
                          CommentControlRepository controls,
                          PostAccess postAccess,
                          PrivacyDecisionService privacy,
                          CommentSafety safety,
                          AccountDirectory accounts,
                          ReactionService reactions,
                          RateLimiter rateLimiter,
                          DomainEventPublisher events,
                          Clock clock,
                          NexoraProperties properties) {
        this.comments = comments;
        this.controls = controls;
        this.postAccess = postAccess;
        this.privacy = privacy;
        this.safety = safety;
        this.accounts = accounts;
        this.reactions = reactions;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.clock = clock;
        this.limits = properties.limits();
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
        rateLimiter.consumeOrThrow(RateLimitPolicy.COMMENT_CREATE, RateLimiter.userKey(actor.userId()));

        String text = normalise(body);
        if (text == null || text.isBlank()) {
            throw NexoraException.validation("body", "REQUIRED", "Write something first.");
        }
        if (LinearScanner.codePointLength(text) > limits.commentBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Comments can be up to %d characters.".formatted(limits.commentBodyMaxChars()));
        }

        // Gate 1: the post itself.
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
            parent = comments.findLive(parentCommentId)
                    .filter(candidate -> candidate.getPostId().equals(postId))
                    .filter(candidate -> candidate.isVisibleTo(actor.userId()))
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));

            if (parent.getDepth() + 1 > Math.min(CommentEntity.MAX_DEPTH, limits.commentMaxDepth())) {
                // Replying at max depth attaches to the same level rather than failing, because to a user
                // there is no meaningful difference and a refusal here is baffling.
                parent = parent.getParentCommentId() == null
                        ? parent
                        : comments.findLive(parent.getParentCommentId()).orElse(parent);
            }
        }

        // A comment held for review is stored, shown to its author, and labelled.
        CommentEntity.State state = !isPostAuthor && shouldHold(control, relationship, text)
                ? CommentEntity.State.HELD
                : CommentEntity.State.PUBLISHED;

        CommentEntity comment = parent == null
                ? CommentEntity.topLevel(Uuid7.generate(), postId, actor.userId(), text, state, now)
                : CommentEntity.reply(Uuid7.generate(), parent, actor.userId(), text, state, now);

        comments.save(comment);

        // Counters move only for published comments. A held comment that is never approved must not have
        // inflated the post's count in the meantime.
        if (state == CommentEntity.State.PUBLISHED) {
            postAccess.adjustCommentCount(postId, +1);
            if (parent != null) {
                parent.adjustReplyCount(+1);
                comments.save(parent);
            }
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
        return viewOf(actor, comment, post.authorId(), null, List.of());
    }

    // ------------------------------------------------------------------ read

    /**
     * Top-level comments with their replies.
     *
     * <p>Two queries for the whole page regardless of thread count: the roots, then every reply for those
     * roots at once. Loading replies per root is the N+1 that makes a comment section slow on exactly the
     * posts where it matters most.
     */
    @Transactional(readOnly = true)
    public List<CommentView> thread(NexoraPrincipal viewer, UUID postId, Instant after, int limit) {
        PostAccess.PostFacts post = postAccess.resolveForActor(viewer, postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));

        int capped = Math.min(Math.max(limit, 1), limits.pageSizeMax());
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();

        List<CommentEntity> candidateRoots = comments.findTopLevel(postId, after, Limit.of(capped)).stream()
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

        // The moderation label stage, in one query for the whole page rather than one per comment. A removed
        // root takes its replies with it: the thread would otherwise render orphaned replies to content that is
        // no longer there, which reads as a rendering bug and re-exposes the removed comment through the
        // quotes and @-mentions in the replies that answered it.
        Set<UUID> withheld = safety.withheldAmong(
                java.util.stream.Stream.concat(
                                candidateRoots.stream().map(CommentEntity::getId),
                                candidateReplies.stream().map(CommentEntity::getId))
                        .toList());

        List<CommentEntity> roots = withheld.isEmpty()
                ? candidateRoots
                : candidateRoots.stream()
                        .filter(comment -> !withheld.contains(comment.getId()))
                        .toList();
        if (roots.isEmpty()) {
            return List.of();
        }

        Map<UUID, List<CommentEntity>> repliesByRoot = candidateReplies.stream()
                .filter(reply -> !withheld.contains(reply.getId()))
                .filter(reply -> !withheld.contains(reply.getRootCommentId()))
                .collect(java.util.stream.Collectors.groupingBy(
                        CommentEntity::getRootCommentId));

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

        List<CommentView> views = new ArrayList<>(roots.size());
        for (CommentEntity root : roots) {
            List<CommentView> replies = repliesByRoot.getOrDefault(root.getId(), List.of()).stream()
                    .map(reply -> viewOf(viewer, reply, post.authorId(),
                            authors.get(reply.getAuthorId()), List.of(), ownReactions))
                    .toList();
            views.add(viewOf(viewer, root, post.authorId(),
                    authors.get(root.getAuthorId()), replies, ownReactions));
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

        return comments.findHeld(postId, Limit.of(THREAD_PAGE)).stream()
                .map(comment -> viewOf(actor, comment, post.authorId(), null, List.of()))
                .toList();
    }

    // ------------------------------------------------------------------ CommentAccess

    /**
     * Resolves a comment for another module, through this reader's own view of it.
     *
     * <p>The composite gate, in the order that matters. Each stage is a separate reason a comment may be
     * invisible, and collapsing any of them into the others is how a report endpoint becomes an existence
     * oracle:
     *
     * <ol>
     *   <li><b>Live</b> — a soft-deleted comment is gone.</li>
     *   <li><b>The post's audience</b> — via {@code PostAccess}, so a comment on a friends-only post is
     *       unreachable by a stranger. This is the stage a hand-rolled copy inside {@code moderation} would
     *       most likely omit, because the comment row itself carries no audience.</li>
     *   <li><b>The comment's own state</b> — {@code HELD} and {@code HIDDEN} are visible only to their author,
     *       which is the post author's control rather than moderation's.</li>
     *   <li><b>The moderation label</b> — already-removed content cannot be reported again. Not a refusal
     *       worth distinguishing: a second report on something already gone would open a case with nothing
     *       left to decide.</li>
     * </ol>
     *
     * <p>Every failure returns the same empty, and the caller turns it into the same {@code 404} an unknown id
     * produces.
     */
    @Override
    @Transactional(readOnly = true)
    public java.util.Optional<CommentFacts> resolveForReader(NexoraPrincipal reader, UUID commentId) {
        if (commentId == null) {
            return java.util.Optional.empty();
        }

        CommentEntity comment = comments.findLive(commentId).orElse(null);
        if (comment == null) {
            return java.util.Optional.empty();
        }

        PostAccess.PostFacts post = postAccess.resolveForActor(reader, comment.getPostId()).orElse(null);
        if (post == null) {
            return java.util.Optional.empty();
        }

        UUID readerId = reader == null || reader.isAnonymous() ? null : reader.userId();
        if (!comment.isVisibleTo(readerId)) {
            return java.util.Optional.empty();
        }

        if (safety.labelFor(commentId).hidesContent()) {
            return java.util.Optional.empty();
        }

        // The parent's author, for a reply. Read without a gate: the parent is on the same post, which this
        // reader has already been cleared for, and only the author id leaves this method.
        UUID replyToAuthorId = comment.getParentCommentId() == null
                ? null
                : comments.findLive(comment.getParentCommentId())
                        .map(CommentEntity::getAuthorId)
                        .orElse(null);

        return java.util.Optional.of(new CommentFacts(
                comment.getId(),
                comment.getPostId(),
                comment.getAuthorId(),
                post.authorId(),
                replyToAuthorId));
    }

    /** Approves a held comment. Only the post author. */
    @Transactional
    public CommentView approve(NexoraPrincipal actor, UUID commentId) {
        CommentEntity comment = comments.findLive(commentId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
        PostAccess.PostFacts post = postAccess.resolveForActor(actor, comment.getPostId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
        requirePostAuthor(actor, post);

        if (comment.getState() == CommentEntity.State.HELD) {
            comment.approve();
            comments.save(comment);
            // Now counted, having deliberately not been counted while held.
            postAccess.adjustCommentCount(comment.getPostId(), +1);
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
        CommentEntity comment = comments.findLive(commentId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));

        if (!comment.getAuthorId().equals(actor.userId())) {
            throw NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND);
        }

        Instant now = clock.instant();
        if (!comment.withinEditWindow(now, limits.commentEditWindow())) {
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
        if (LinearScanner.codePointLength(text) > limits.commentBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Comments can be up to %d characters.".formatted(limits.commentBodyMaxChars()));
        }

        // Resolved through the ordinary gate, so an edit is refused once the post becomes invisible to its own
        // commenter — a post whose audience narrowed, or whose author blocked them since. Without this, a comment
        // on a post its writer can no longer reach would still be editable by them.
        PostAccess.PostFacts post = postAccess.resolveForActor(actor, comment.getPostId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));

        boolean isPostAuthor = post.authorId().equals(actor.userId());
        CommentControlEntity control = controlsFor(post.authorId());
        Relationship relationship = privacy.relationshipFor(actor, post.authorId());

        boolean wasPublished = comment.isPublished();
        comment.edit(text, now);

        // Re-screened, and skipped for an author editing a comment on their own post — the same exemption
        // create() makes, for the same reason: nobody is held by their own settings in their own thread.
        if (wasPublished && !isPostAuthor && shouldHold(control, relationship, text)) {
            comment.hold();
            postAccess.adjustCommentCount(comment.getPostId(), -1);
            log.info("Comment {} edited by {} and re-held for review", commentId, actor.userId());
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
        CommentEntity comment = comments.findLive(commentId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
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
        CommentEntity comment = comments.findLive(commentId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
        PostAccess.PostFacts post = postAccess.resolveForActor(actor, comment.getPostId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));
        requirePostAuthor(actor, post);

        if (comment.isPublished()) {
            comment.hide(clock.instant());
            comments.save(comment);
            postAccess.adjustCommentCount(comment.getPostId(), -1);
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
        CommentEntity comment = comments.findLive(commentId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMENT_NOT_FOUND));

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
        comment.softDelete(clock.instant());
        comments.save(comment);

        if (wasPublished) {
            postAccess.adjustCommentCount(comment.getPostId(), -1);
            if (comment.getParentCommentId() != null) {
                comments.findLive(comment.getParentCommentId()).ifPresent(parent -> {
                    parent.adjustReplyCount(-1);
                    comments.save(parent);
                });
            }
        }
        log.info("Comment {} deleted by {} (post author: {})",
                commentId, actor.userId(), isPostAuthor && !isCommentAuthor);
    }

    // ------------------------------------------------------------------ controls

    @Transactional(readOnly = true)
    public CommentControlEntity ownControls(NexoraPrincipal actor) {
        return controlsFor(actor.userId());
    }

    @Transactional
    public CommentControlEntity updateControls(NexoraPrincipal actor, PrivacyLevel whoCanComment,
                                               PrivacyLevel holdFrom, String[] keywords) {
        CommentControlEntity control = controls.findById(actor.userId())
                .orElseGet(() -> new CommentControlEntity(actor.userId()));
        control.update(whoCanComment, holdFrom, keywords);
        controls.save(control);
        log.info("Comment controls updated for {}", actor.userId());
        return control;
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
        return viewOf(viewer, comment, postAuthorId, cachedAuthor, replies, Map.of());
    }

    private CommentView viewOf(NexoraPrincipal viewer, CommentEntity comment, UUID postAuthorId,
                               AccountDirectory.Account cachedAuthor, List<CommentView> replies,
                               Map<UUID, String> ownReactions) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        boolean own = viewerId != null && viewerId.equals(comment.getAuthorId());

        AccountDirectory.Account author = cachedAuthor != null
                ? cachedAuthor
                : accounts.findById(comment.getAuthorId()).orElse(null);

        int maxDepth = Math.min(CommentEntity.MAX_DEPTH, limits.commentMaxDepth());

        return new CommentView(
                comment.getId(),
                comment.getPostId(),
                comment.getAuthorId(),
                author == null ? null : author.handle(),
                author == null ? null : author.displayName(),
                comment.getParentCommentId(),
                comment.getDepth(),
                comment.getBody(),
                comment.getReactionCount(),
                comment.getReplyCount(),
                ownReactions.get(comment.getId()),
                comment.getState().name(),
                own && comment.getState() == CommentEntity.State.HELD,
                comment.getPinnedAt() != null,
                viewerId != null && comment.getDepth() < maxDepth,
                own,
                viewerId != null && viewerId.equals(postAuthorId),
                comment.getEditedAt(),
                comment.getCreatedAt(),
                replies);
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
}
