package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PollView;
import com.nexora.posts.api.PostCreated;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.CustomAudienceMemberRepository;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.domain.VisibilityEvaluator;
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
 * Creating, reading, editing and deleting posts.
 *
 * <h2>Every read goes through the privacy gate</h2>
 * There is no internal read that skips {@link PrivacyDecisionService}, and the list path uses the batch
 * form so applying the gate to a page costs a fixed number of queries rather than one per post.
 *
 * <h2>The audience ceiling is applied at write time and again at read time</h2>
 * At write time, so the author sees what they actually published; at read time, so tightening the ceiling
 * later narrows posts that are already out. Doing only the first would make a privacy change apply to
 * nothing existing — the exact complaint behind "I made my account private and my old posts stayed
 * public". Doing only the second would show the author a wider audience than the post really has.
 */
@Service
public class PostService {

    private static final Logger log = LoggerFactory.getLogger(PostService.class);

    /** How far back an identical body is interesting as a duplication signal. */
    private static final Duration DUPLICATE_WINDOW = Duration.ofHours(24);
    /**
     * Distinct authors posting an identical body inside the window before it is worth recording.
     *
     * <p>A threshold for a <em>log line and a future moderation signal</em>, not for a refusal. See the
     * comment at the call site for why refusing here would be a product bug.
     */
    private static final long DUPLICATE_AUTHOR_THRESHOLD = 3;

    private final PostRepository posts;
    private final PostEntityRefRepository entities;
    private final CustomAudienceMemberRepository customAudience;
    private final com.nexora.posts.infrastructure.PostMediaRepository postMedia;
    private final PostEntityExtractor extractor;
    private final PrivacyDecisionService privacy;
    private final VisibilityEvaluator evaluator;
    private final PostVisibility visibility;
    private final AccountDirectory accounts;
    private final com.nexora.reactions.domain.ReactionService reactions;
    private final com.nexora.media.api.MediaAccess mediaAccess;
    private final com.nexora.moderation.api.RestrictionCheck restrictions;
    /**
     * The repository, not {@code BookmarkService}.
     *
     * <p>Deliberate: {@code BookmarkService} depends on {@code PostFeedHydration}, which is implemented by a
     * class that depends on this one. Injecting the service here would close that cycle and Spring would refuse
     * to start. Reading the rows directly is also all this needs — the projection wants one boolean per post,
     * not the saving policy.
     */
    private final com.nexora.posts.infrastructure.BookmarkRepository bookmarks;
    /**
     * The service, not the repositories.
     *
     * <p>Unlike {@code bookmarks} above, this closes no cycle: {@code PollService} depends on
     * {@code PostVisibility} and {@code PostRepository}, neither of which depends on this class. And unlike a
     * bookmark's single boolean, a poll's view carries the disclosure rule for its per-option counts — that
     * rule must live in one place, so the projection asks for it rather than reimplementing it.
     */
    private final PollService polls;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final Clock clock;
    private final NexoraProperties.Limits limits;

    public PostService(PostRepository posts,
                       PostEntityRefRepository entities,
                       CustomAudienceMemberRepository customAudience,
                       com.nexora.posts.infrastructure.PostMediaRepository postMedia,
                       PostEntityExtractor extractor,
                       PrivacyDecisionService privacy,
                       VisibilityEvaluator evaluator,
                       PostVisibility visibility,
                       AccountDirectory accounts,
                       com.nexora.reactions.domain.ReactionService reactions,
                       com.nexora.media.api.MediaAccess mediaAccess,
                       com.nexora.moderation.api.RestrictionCheck restrictions,
                       com.nexora.posts.infrastructure.BookmarkRepository bookmarks,
                       PollService polls,
                       RateLimiter rateLimiter,
                       DomainEventPublisher events,
                       Clock clock,
                       NexoraProperties properties) {
        this.posts = posts;
        this.entities = entities;
        this.customAudience = customAudience;
        this.postMedia = postMedia;
        this.extractor = extractor;
        this.privacy = privacy;
        this.evaluator = evaluator;
        this.visibility = visibility;
        this.accounts = accounts;
        this.reactions = reactions;
        this.mediaAccess = mediaAccess;
        this.restrictions = restrictions;
        this.bookmarks = bookmarks;
        this.polls = polls;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.clock = clock;
        this.limits = properties.limits();
    }

    // ------------------------------------------------------------------ create

    /**
     * Publishes a text post.
     *
     * @throws NexoraException {@code VALIDATION_FAILED}, {@code RATE_LIMITED}, or
     *         {@code ACCOUNT_RESTRICTED} when the author's state forbids writing
     */
    @Transactional
    public PostView create(NexoraPrincipal author, CreatePostCommand command) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.POST_CREATE, RateLimiter.userKey(author.userId()));

        // Before anything else, and before the rate limiter's cost is meaningful: an account under a posting
        // restriction must be refused with a reason and an end time rather than told it is going too fast.
        // Checked on the write path rather than trusted to a worker having lifted it, so the restriction holds
        // for exactly as long as the notice said it would.
        restrictions.requireNotRestricted(author.userId(),
                com.nexora.moderation.api.RestrictionCheck.Capability.POST);

        String body = normaliseBody(command.body());
        boolean hasMedia = command.mediaAssetIds() != null && !command.mediaAssetIds().isEmpty();

        boolean hasPoll = command.poll() != null;

        // A post needs a body, media or a poll — not necessarily more than one. Requiring text alongside an
        // image would force a caption onto every photo, and requiring media alongside text would break the
        // plain text post — the check has to be "something", not "everything".
        if ((body == null || body.isBlank()) && !hasMedia && !hasPoll) {
            throw NexoraException.validation("body", "REQUIRED", "Write something or add a photo first.");
        }

        // A poll and media together have no unambiguous `kind`, and the column holds one value. Refused
        // rather than silently preferring one: a client that sent both meant something, and quietly dropping
        // the photo would be worse than saying so.
        if (hasPoll && hasMedia) {
            throw NexoraException.validation("poll", "POLL_WITH_MEDIA",
                    "A poll and a photo are two different posts. Post them separately.");
        }
        if (body != null
                && com.nexora.platform.text.LinearScanner.codePointLength(body) > limits.postBodyMaxChars()) {
            // Counted in code points, not chars. A body of 5000 emoji is 5000 characters to a user and
            // 10000 to String.length(), and refusing it as "too long" would be wrong.
            throw NexoraException.validation("body", "TOO_LONG",
                    "Posts can be up to %d characters.".formatted(limits.postBodyMaxChars()));
        }

        // The account's standing ceiling narrows the chosen audience. Narrower always wins.
        Audience chosen = command.audience() == null
                ? privacy.settingsOf(author.userId()).audience(PrivacySetting.DEFAULT_POST_AUDIENCE)
                : command.audience();
        PrivacyLevel ceiling = privacy.settingsOf(author.userId())
                .level(PrivacySetting.POST_VISIBILITY_CEILING);
        Audience effective = evaluator.effectiveAudience(chosen, ceiling);

        if (effective != chosen) {
            log.debug("Audience narrowed from {} to {} by the author's ceiling {}",
                    chosen, effective, ceiling);
        }

        // Near-duplicate signal. Computed here because the plaintext is in hand.
        //
        // It is deliberately NOT a gate, and an earlier version of this method got that wrong: it refused
        // a post whose normalised text had been published by three other accounts within a day. That
        // reads as sensible anti-spam and is badly wrong in practice, because the shortest and most
        // duplicated bodies on any social platform are the entirely legitimate ones — "Congratulations!",
        // "Happy Diwali", "Good morning". The fourth person to write "Happy birthday!" would have been
        // told to put it in their own words. SimHash's own contract says it must never gate anything; this
        // is what honouring that looks like.
        //
        // The duplication count is logged so the pattern is visible, and the stored hash is what the
        // moderation queue will cluster on when it exists — where a human sees the cluster rather than an
        // innocent user seeing a refusal.
        Long simhash = body == null ? null : com.nexora.platform.text.SimHash.of(body);
        if (simhash != null) {
            long duplicateAuthors = posts.countRecentDuplicatesByOthers(
                    simhash, author.userId(), clock.instant().minus(DUPLICATE_WINDOW));
            if (duplicateAuthors >= DUPLICATE_AUTHOR_THRESHOLD) {
                log.info("Near-duplicate body: {} other account(s) posted the same text in {}h "
                                + "(author={}). Recorded as a signal; the post is not refused.",
                        duplicateAuthors, DUPLICATE_WINDOW.toHours(), author.userId());
            }
        }

        UUID postId = Uuid7.generate();
        Instant now = clock.instant();

        // Media is claimed before the post row is written so the kind reflects what was actually attached
        // rather than what was requested. A client sending three asset ids of which one is stale publishes a
        // two-image post, and calling that a GALLERY when only one image survived would be wrong.
        List<UUID> attachedMedia = hasMedia
                ? mediaAccess.attach(author.userId(), com.nexora.media.api.MediaAccess.AttachmentTarget.POST,
                        postId, command.mediaAssetIds())
                : List.of();

        PostEntity post = PostEntity.publish(
                postId,
                author.userId(),
                // A poll overrides the media-derived kind. Media alongside a poll was already refused above,
                // so this is not hiding a conflict.
                hasPoll ? PostEntity.Kind.POLL : kindFor(attachedMedia.size()),
                body,
                effective,
                command.replySettings() == null
                        ? PostEntity.ReplySettings.EVERYONE
                        : command.replySettings(),
                command.allowReshare(),
                command.language(),
                simhash,
                now);

        posts.save(post);

        for (int index = 0; index < attachedMedia.size(); index++) {
            postMedia.save(new PostMediaEntity(postId, attachedMedia.get(index), index));
        }

        // Inside this transaction, so a rejected poll rejects the post rather than leaving a POLL-kind post
        // with no poll attached — a shape every reader would then have to handle.
        PollView pollView = null;
        if (hasPoll) {
            PollEntity poll = polls.attach(postId, command.poll(), now);
            pollView = polls.forPost(postId, author.userId()).orElse(null);
            log.debug("Post {} carries poll {}", postId, poll.getId());
        }

        // extract() already returns an empty extraction for a null or blank body, so a media-only post needs
        // no special case here.
        PostEntityExtractor.Extraction extraction = extractor.extract(postId, body, author);
        if (!extraction.spans().isEmpty()) {
            entities.saveAll(extraction.spans());
        }

        if (effective == Audience.CUSTOM) {
            persistCustomAudience(postId, author, command.customAudienceUserIds());
        }

        log.info("Published post {} by {} with audience {} ({} entit(ies), {} mention(s) to notify, "
                        + "{} media asset(s))",
                postId, author.userId(), effective, extraction.spans().size(),
                extraction.notifiable().size(), attachedMedia.size());

        // Appended to the outbox in this transaction, so the post and the intent to fan it out commit
        // together. Fan-out then happens after the drain worker picks the row up, which is why creating a
        // post is fast regardless of how many followers the author has.
        events.publish(new PostCreated(
                Uuid7.generate(), postId, author.userId(), effective, extraction.notifiable(),
                post.getCreatedAt(), clock.instant()));

        return viewOf(author, post, extraction.spans(), null);
    }

    // ------------------------------------------------------------------ repost and quote

    /**
     * Reposts a post, or quotes it with words of the caller's own.
     *
     * <h2>A repost is a post row, not a join table</h2>
     * The schema says so — {@code posts_post.original_post_id} with
     * {@code CHECK ((kind IN ('REPOST','QUOTE')) = (original_post_id IS NOT NULL))} — and it is the right
     * model: a repost appears in timelines, can be deleted, can be reported, and carries its own audience. A
     * join table would need every one of those behaviours reimplemented against it.
     *
     * <h2>Repost chains are collapsed; quote chains are not</h2>
     * Reposting a repost points at the <b>root</b> original. Otherwise a popular post accumulates a chain
     * whose depth is the number of people who happened to reshare a reshare, every link of which renders as an
     * extra card, and the share count lands on the wrong post. A quote is different: it has its own body, so
     * it is a real post and quoting it is a comment on <em>that</em>, not on its parent.
     *
     * <h2>What is checked, in order</h2>
     * <ol>
     *   <li>the target's visibility gate — you cannot reshare what you cannot see, and the failure is
     *       {@code POST_NOT_FOUND} so this is not a probe;</li>
     *   <li>{@code allow_reshare} on the target, which is the author's own control;</li>
     *   <li>for a plain repost, whether this account already reposted it — idempotent, because a double tap
     *       must not produce two.</li>
     * </ol>
     *
     * <p>Note the deliberate gap: the repost's <em>own</em> audience is the caller's default, and a repost of a
     * public post can therefore be narrower than the original but never wider, because the original was
     * already visible to the caller and resharing does not grant anybody new access to it — the embedded view
     * is re-gated per viewer. See {@code PostView.SharedPost}.
     *
     * @param body null or blank for a plain repost; anything else makes it a quote
     * @throws NexoraException {@code POST_NOT_FOUND}, {@code RESHARE_NOT_PERMITTED}
     */
    @Transactional
    public PostView share(NexoraPrincipal author, UUID targetPostId, String body,
                          Audience requestedAudience) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.POST_CREATE, RateLimiter.userKey(author.userId()));
        restrictions.requireNotRestricted(author.userId(),
                com.nexora.moderation.api.RestrictionCheck.Capability.POST);

        PostEntity target = posts.findLive(targetPostId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        gateOrThrow(author, target);

        if (!target.isAllowReshare()) {
            // A 403 rather than a 404, uniquely. The caller is looking at the post, so hiding it would be a
            // lie that invites a retry. See RESHARE_NOT_PERMITTED's javadoc.
            throw new NexoraException(ErrorCode.RESHARE_NOT_PERMITTED);
        }

        String quoteBody = normaliseBody(body);
        boolean isQuote = quoteBody != null && !quoteBody.isBlank();
        if (isQuote
                && com.nexora.platform.text.LinearScanner.codePointLength(quoteBody)
                        > limits.postBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Posts can be up to %d characters.".formatted(limits.postBodyMaxChars()));
        }

        // Collapse a repost of a repost to the root. A quote keeps its immediate parent.
        UUID originalId = target.getId();
        if (!isQuote && target.getKind() == PostEntity.Kind.REPOST
                && target.getOriginalPostId() != null) {
            originalId = target.getOriginalPostId();
        }
        if (originalId.equals(target.getId()) && target.getAuthorId().equals(author.userId())
                && !isQuote) {
            // Reposting your own post is permitted on most platforms and is usually an accident here, but
            // refusing it would be a surprise. Allowed; noted so the decision is visible.
            log.debug("{} is reposting their own post {}", author.userId(), targetPostId);
        }

        if (!isQuote) {
            Optional<PostEntity> existing = posts.findRepostBy(author.userId(), originalId);
            if (existing.isPresent()) {
                // Idempotent. A second tap returns the repost already made rather than a 409, because the
                // caller's intent — "this should be on my timeline" — is already satisfied.
                return viewOf(author, existing.get(), List.of(), null);
            }
        }

        Audience chosen = requestedAudience == null
                ? privacy.settingsOf(author.userId()).audience(PrivacySetting.DEFAULT_POST_AUDIENCE)
                : requestedAudience;
        Audience effective = evaluator.effectiveAudience(chosen,
                privacy.settingsOf(author.userId()).level(PrivacySetting.POST_VISIBILITY_CEILING));

        UUID postId = Uuid7.generate();
        Instant now = clock.instant();

        PostEntity share = PostEntity.share(
                postId,
                author.userId(),
                isQuote ? PostEntity.Kind.QUOTE : PostEntity.Kind.REPOST,
                originalId,
                isQuote ? quoteBody : null,
                effective,
                PostEntity.ReplySettings.EVERYONE,
                true,
                null,
                isQuote ? com.nexora.platform.text.SimHash.of(quoteBody) : null,
                now);
        posts.save(share);

        // The counter lands on whatever was actually shared, which for a collapsed repost chain is the root
        // rather than the intermediate repost the caller tapped.
        posts.adjustShareCount(originalId, 1);

        // A quote's body can carry mentions and hashtags exactly like any other post; a repost has no body.
        List<PostEntityRef> spans = List.of();
        if (isQuote) {
            PostEntityExtractor.Extraction extraction = extractor.extract(postId, quoteBody, author);
            spans = extraction.spans();
            if (!spans.isEmpty()) {
                entities.saveAll(spans);
            }
        }

        log.info("{} {} post {} as {} (audience {})", author.userId(),
                isQuote ? "quoted" : "reposted", originalId, postId, effective);

        events.publish(new PostCreated(
                Uuid7.generate(), postId, author.userId(), effective,
                isQuote ? extractNotifiable(spans) : List.of(),
                share.getCreatedAt(), clock.instant()));

        return viewOf(author, share, spans, null);
    }

    /**
     * Undoes a plain repost.
     *
     * <p>Idempotent: un-reposting something you have not reposted is success. Soft-deletes the repost row like
     * any other deletion, so the same appeal window applies, and decrements the original's counter.
     *
     * <p>Deliberately does not touch quotes. A quote is a post somebody wrote; removing it belongs to the
     * normal delete path, where the client shows a "delete this post?" confirmation rather than un-toggling a
     * button.
     */
    @Transactional
    public void unshare(NexoraPrincipal author, UUID targetPostId) {
        // Resolved through the same collapse rule as share(), so un-reposting from the card the user tapped
        // finds the repost even when that card was itself a repost.
        UUID originalId = posts.findLive(targetPostId)
                .map(target -> target.getKind() == PostEntity.Kind.REPOST
                        && target.getOriginalPostId() != null
                        ? target.getOriginalPostId()
                        : target.getId())
                .orElse(targetPostId);

        posts.findRepostBy(author.userId(), originalId).ifPresent(repost -> {
            repost.softDelete(clock.instant());
            posts.save(repost);
            posts.adjustShareCount(originalId, -1);
            events.publish(new com.nexora.posts.api.PostDeleted(
                    Uuid7.generate(), repost.getId(), author.userId(), author.userId(), true,
                    clock.instant()));
            log.info("{} removed their repost {} of {}", author.userId(), repost.getId(), originalId);
        });
    }

    /** The resolved mention targets from a set of spans. */
    private static List<UUID> extractNotifiable(List<PostEntityRef> spans) {
        return spans.stream()
                .filter(span -> span.getKind() == PostEntityRef.Kind.MENTION && span.isResolved())
                .map(PostEntityRef::getTargetUserId)
                .filter(java.util.Objects::nonNull)
                .distinct()
                .toList();
    }

    // ------------------------------------------------------------------ read

    /**
     * Reads one post.
     *
     * @throws NexoraException {@code POST_NOT_FOUND} when the post is absent, deleted, or not visible to
     *         this viewer — all three indistinguishable
     */
    @Transactional(readOnly = true)
    public PostView read(NexoraPrincipal viewer, UUID postId) {
        PostEntity post = posts.findLive(postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));

        gateOrThrow(viewer, post);

        return viewOf(viewer, post, entities.findByPostId(postId), null);
    }

    /**
     * An author's timeline, as this viewer may see it.
     *
     * <p>The gate is applied per post via the batch form, then denied posts are dropped from the page
     * rather than replaced with a placeholder. A placeholder would tell the viewer that something exists
     * and is hidden, which for a friends-only post is precisely what must not be disclosed.
     *
     * <p>Because denials are dropped, a page can come back shorter than {@code limit}. That is correct and
     * clients must treat the cursor, not the count, as the signal for whether more exists.
     */
    @Transactional(readOnly = true)
    public List<PostView> authorTimeline(NexoraPrincipal viewer, UUID authorId, Instant before,
                                        int limit) {
        int capped = Math.min(Math.max(limit, 1), limits.pageSizeMax());

        // The profile gate first: an invisible profile has no visible timeline, and checking each post
        // individually would leak the existence of public posts by an otherwise-hidden account.
        PrivacyDecision profileGate = privacy.canViewProfile(viewer, authorId);
        if (profileGate.isDenied()) {
            profileGate.enforce();
        }

        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_POST_LISTS,
                viewer == null || viewer.isAnonymous()
                        ? RateLimiter.accountKey("anonymous")
                        : RateLimiter.userKey(viewer.userId()));

        List<PostEntity> page = posts.findAuthorTimeline(authorId, before, Limit.of(capped));
        return project(viewer, page);
    }

    /** Recent public posts. The signed-out discover surface. */
    @Transactional(readOnly = true)
    public List<PostView> publicRecent(NexoraPrincipal viewer, Instant before, int limit) {
        int capped = Math.min(Math.max(limit, 1), limits.pageSizeMax());

        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_POST_LISTS,
                viewer == null || viewer.isAnonymous()
                        ? RateLimiter.accountKey("anonymous")
                        : RateLimiter.userKey(viewer.userId()));

        return project(viewer, posts.findPublicRecent(before, Limit.of(capped)));
    }

    /**
     * Hydrates specific posts, in a caller-supplied order, through the ordinary privacy gate.
     *
     * <p>Backs {@code PostAccess.hydrate}, which exists for {@code feed}: the feed decides which posts and in
     * what order, and knows nothing about how one is stored or projected. Without this the feed would read
     * {@code posts_post} itself and there would be a second visibility gate in the codebase — the one thing
     * the privacy design cannot survive.
     *
     * <p>{@code findAllLiveByIdIn} returns rows in whatever order the database finds them, which for a ranked
     * feed is no order at all. The result is re-sorted into {@code postIds} order here, because a feed whose
     * ranking is silently discarded during hydration looks like a ranking bug and is not one.
     *
     * <p>Posts the viewer may not see are omitted, so the returned list can be shorter than the input. No
     * read budget is consumed: the caller has already spent one for the page, and charging twice for a single
     * feed request would make the anti-scraping limit fire at half the intended traffic.
     */
    @Transactional(readOnly = true)
    public List<PostView> hydrateOrdered(NexoraPrincipal viewer, List<UUID> postIds) {
        if (postIds == null || postIds.isEmpty()) {
            return List.of();
        }

        List<PostEntity> found = posts.findAllLiveByIdIn(postIds);
        Map<UUID, PostEntity> byId = found.stream()
                .collect(java.util.stream.Collectors.toMap(PostEntity::getId, p -> p, (a, b) -> a));

        List<PostEntity> ordered = new ArrayList<>(postIds.size());
        for (UUID id : postIds) {
            PostEntity post = byId.get(id);
            if (post != null) {
                ordered.add(post);
            }
        }

        return project(viewer, ordered);
    }

    // ------------------------------------------------------------------ edit / delete

    /**
     * Edits the body, within the configured window.
     *
     * <p>The window exists because an unlimited edit turns a widely-shared post into a bait-and-switch: a
     * benign post collects reach, then becomes something else. 24 hours is long enough to fix a typo and
     * short enough that the reach a post has already earned still belongs to what it said.
     */
    @Transactional
    public PostView edit(NexoraPrincipal author, UUID postId, String newBody) {
        PostEntity post = posts.findLive(postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));

        requireAuthor(author, post);

        Instant now = clock.instant();
        if (!post.withinEditWindow(now, limits.postEditWindow())) {
            throw new NexoraException(ErrorCode.GONE,
                    "This post can no longer be edited.");
        }

        String body = normaliseBody(newBody);
        if (body == null || body.isBlank()) {
            throw NexoraException.validation("body", "REQUIRED", "A post can't be empty.");
        }
        if (com.nexora.platform.text.LinearScanner.codePointLength(body) > limits.postBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Posts can be up to %d characters.".formatted(limits.postBodyMaxChars()));
        }

        post.edit(body, post.getSimhash(), now);
        posts.save(post);

        // Offsets move with the text, so the spans are rebuilt rather than diffed.
        entities.deleteByPostId(postId);
        PostEntityExtractor.Extraction extraction = extractor.extract(postId, body, author);
        if (!extraction.spans().isEmpty()) {
            entities.saveAll(extraction.spans());
        }

        log.info("Post {} edited by {}", postId, author.userId());
        return viewOf(author, post, extraction.spans(), null);
    }

    /**
     * Narrows or widens a post's audience after publication.
     *
     * <p>Separate from {@link #edit} so it does not set {@code editedAt}: a privacy change is not a content
     * change, and marking it as one would make every tightening look to readers like the text had been
     * altered.
     */
    @Transactional
    public PostView changeAudience(NexoraPrincipal author, UUID postId, Audience audience,
                                  List<UUID> customUserIds) {
        PostEntity post = posts.findLive(postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        requireAuthor(author, post);

        PrivacyLevel ceiling = privacy.settingsOf(author.userId())
                .level(PrivacySetting.POST_VISIBILITY_CEILING);
        Audience effective = evaluator.effectiveAudience(audience, ceiling);

        post.changeAudience(effective);
        posts.save(post);

        if (effective == Audience.CUSTOM) {
            persistCustomAudience(postId, author, customUserIds);
        }

        log.info("Post {} audience changed to {} by {}", postId, effective, author.userId());
        return viewOf(author, post, entities.findByPostId(postId), null);
    }

    /**
     * Soft-deletes a post.
     *
     * <p>Soft, because a successful appeal has to be able to restore something. The row stays and every
     * read index is partial on {@code deleted_at IS NULL}, so a deleted post costs nothing and is
     * unreachable through any normal path.
     */
    @Transactional
    public void delete(NexoraPrincipal author, UUID postId) {
        PostEntity post = posts.findLive(postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        requireAuthor(author, post);

        Instant deletedAt = clock.instant();
        post.softDelete(deletedAt);
        posts.save(post);

        // Release the media so the reaper can collect it. The link rows stay: they are what lets a successful
        // appeal restore the post with its images in the right order, and a soft delete that destroyed the
        // ordering would restore a scrambled gallery.
        mediaAccess.detachAll(com.nexora.media.api.MediaAccess.AttachmentTarget.POST, postId);

        // Same transaction as the delete, through the outbox. Derived surfaces — timelines first — cannot be
        // purged from here without this module knowing about them, which is the coupling the event exists to
        // avoid. Before it existed, TimelineEntryRepository.deleteByPost had no caller at all.
        events.publish(new com.nexora.posts.api.PostDeleted(
                Uuid7.generate(), postId, post.getAuthorId(), author.userId(), true, deletedAt));

        log.info("Post {} deleted by {}", postId, author.userId());
    }

    // ------------------------------------------------------------------ internals

    /**
     * Applies the gate to a single post.
     *
     * <p>Delegates to {@link PostVisibility}, which is the one place a post's visibility is decided — including
     * the {@code CUSTOM} membership lookup that the privacy module cannot perform because the table belongs to
     * this module.
     */
    private void gateOrThrow(NexoraPrincipal viewer, PostEntity post) {
        PrivacyDecision decision = visibility.decide(viewer, post);
        if (decision.isDenied()) {
            log.debug("Post {} withheld from {} by rule {} ({})",
                    post.getId(), viewer == null ? null : viewer.userId(),
                    decision.rule(), decision.reason());
            decision.enforce();
        }
    }

    /**
     * Projects a page, dropping anything the viewer may not see.
     *
     * <p>Fixed query count: one batch privacy decision, one entity fetch, one author fetch, one
     * custom-audience membership fetch. Six relationship queries live inside the first. A 20-post page
     * therefore costs the same as a 1-post page plus row transfer.
     */
    private List<PostView> project(NexoraPrincipal viewer, List<PostEntity> page) {
        if (page.isEmpty()) {
            return List.of();
        }

        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();

        Map<UUID, Audience> authorAudiences = new HashMap<>();
        Set<UUID> customPostIds = new LinkedHashSet<>();
        for (PostEntity post : page) {
            // One audience per author. A page with several posts by one author at different audiences
            // needs per-post evaluation, so the batch decision is used as a fast pre-filter and each post
            // is then checked against its own audience below.
            authorAudiences.putIfAbsent(post.getAuthorId(), post.getAudience());
            if (post.getAudience() == Audience.CUSTOM) {
                customPostIds.add(post.getId());
            }
        }

        Set<UUID> customMemberships = viewerId == null || customPostIds.isEmpty()
                ? Set.of()
                : Set.copyOf(customAudience.findMembershipsAmong(viewerId, customPostIds));

        Set<UUID> authorIds = authorAudiences.keySet();
        Map<UUID, AccountDirectory.Account> authors = accounts.findAllById(authorIds).stream()
                .collect(java.util.stream.Collectors.toMap(
                        AccountDirectory.Account::userId, account -> account));
        Map<UUID, com.nexora.privacy.api.PrivacySettings> settings = privacy.settingsOf(authorIds);
        Map<UUID, Relationship> relationships = new HashMap<>();
        for (UUID authorId : authorIds) {
            relationships.put(authorId, privacy.relationshipFor(viewer, authorId));
        }

        Map<UUID, List<com.nexora.posts.domain.PostEntityRef>> spansByPost =
                entities.findByPostIdIn(page.stream().map(PostEntity::getId).toList()).stream()
                        .collect(java.util.stream.Collectors.groupingBy(
                                com.nexora.posts.domain.PostEntityRef::getPostId));

        // Safety labels for the whole page in one query. This path does not go through PostVisibility — it
        // batches everything the evaluator needs — so the label has to be supplied here too. Forgetting it is
        // how a removed post stays visible in the feed while 404ing on its own page, which is worse than either
        // consistent outcome because it looks like a caching bug rather than a moderation one.
        Map<UUID, com.nexora.privacy.api.ContentLabel> labels = visibility.labelsFor(
                page.stream().map(PostEntity::getId).toList());

        List<PostEntity> allowed = new ArrayList<>(page.size());
        // Media is resolved after the gate, below, so no signed URL is minted for a post the viewer cannot
        // see. Minting first and discarding would be cheaper to write and would put a working capability for
        // a friends-only photo into a response we then filtered — the URL is the leak, not the row.
        for (PostEntity post : page) {
            PrivacyDecision decision = evaluator.evaluateContent(
                    viewer,
                    authors.get(post.getAuthorId()),
                    relationships.get(post.getAuthorId()),
                    settings.getOrDefault(post.getAuthorId(),
                            com.nexora.privacy.api.PrivacySettings.failClosed(post.getAuthorId())),
                    post.getAudience(),
                    customMemberships.contains(post.getId()),
                    post.isDeleted(),
                    labels.get(post.getId()),
                    ErrorCode.POST_NOT_FOUND);
            if (decision.isAllowed()) {
                allowed.add(post);
            }
        }

        // The viewer's own reactions for the whole page in one query. Asking per post is the N+1 that makes
        // rendering "you reacted" unaffordable, and every post needs it.
        LinkedHashSet<UUID> allowedIds = allowed.stream().map(PostEntity::getId)
                .collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new));

        Map<UUID, String> ownReactions = reactions.ownReactionsAmong(
                viewerId,
                com.nexora.reactions.api.ReactionTarget.POST,
                allowedIds);

        // And the viewer's own bookmarks, for the same reason and in the same shape: one query for the page.
        // Per-post would be the N+1 that makes the save button's state unaffordable, and a save button stuck on
        // "unsaved" is worse than none — it invites the user to save what they already saved.
        Set<UUID> saved = viewerId == null || allowedIds.isEmpty()
                ? Set.of()
                : Set.copyOf(bookmarks.findSavedAmong(viewerId, allowedIds));

        Map<UUID, List<com.nexora.media.api.MediaView>> mediaByPost = mediaFor(allowed);

        // Polls for the whole page in three queries. Per post it would be 3N on the feed's hottest path.
        List<UUID> pollPostIds = allowed.stream()
                .filter(post -> post.getKind() == PostEntity.Kind.POLL)
                .map(PostEntity::getId)
                .toList();
        Map<UUID, PollView> pollsByPost = pollPostIds.isEmpty()
                ? Map.of()
                : polls.forPosts(pollPostIds, viewerId);

        Map<UUID, PostView.SharedPost> sharedByPost = sharedPostsFor(viewer, allowed);

        List<PostView> visible = new ArrayList<>(allowed.size());
        for (PostEntity post : allowed) {
            visible.add(viewOf(viewer, post,
                    spansByPost.getOrDefault(post.getId(), List.of()),
                    authors.get(post.getAuthorId()),
                    ownReactions.get(post.getId()),
                    saved.contains(post.getId()),
                    mediaByPost.getOrDefault(post.getId(), List.of()),
                    pollsByPost.get(post.getId()),
                    sharedByPost.get(post.getId())));
        }
        return List.copyOf(visible);
    }

    /**
     * Embedded originals for a page of posts, gated per viewer.
     *
     * <p>Two queries for the page: the originals, then their media. Each original still goes through
     * {@link PostVisibility#decide} individually — that is a per-post decision and batching it would mean
     * reimplementing the gate, which is the one thing that must not have a second implementation. The
     * decisions are cheap because the relationship and privacy-settings reads they need were already batched
     * by the caller for the page's own authors; an original by a third party costs a lookup, which is the
     * honest price of not leaking it.
     */
    private Map<UUID, PostView.SharedPost> sharedPostsFor(NexoraPrincipal viewer,
                                                          List<PostEntity> page) {
        List<UUID> originalIds = page.stream()
                .map(PostEntity::getOriginalPostId)
                .filter(java.util.Objects::nonNull)
                .distinct()
                .toList();
        if (originalIds.isEmpty()) {
            return Map.of();
        }

        Map<UUID, PostEntity> originals = new java.util.LinkedHashMap<>();
        for (PostEntity original : posts.findOriginalsByIdIn(originalIds)) {
            originals.put(original.getId(), original);
        }
        Map<UUID, List<com.nexora.media.api.MediaView>> originalMedia =
                mediaFor(List.copyOf(originals.values()));

        Map<UUID, PostView.SharedPost> byPost = new java.util.LinkedHashMap<>();
        // Cached per original id, so two reposts of the same post on one page cost one decision.
        Map<UUID, PostView.SharedPost> resolved = new java.util.HashMap<>();
        for (PostEntity post : page) {
            UUID originalId = post.getOriginalPostId();
            if (originalId == null) {
                continue;
            }
            PostView.SharedPost view = resolved.computeIfAbsent(originalId, id -> {
                PostEntity original = originals.get(id);
                if (original == null || visibility.decide(viewer, original).isDenied()) {
                    return PostView.SharedPost.unavailable(id);
                }
                return sharedViewOf(original, originalMedia.getOrDefault(id, List.of()));
            });
            byPost.put(post.getId(), view);
        }
        return Map.copyOf(byPost);
    }

    /**
     * Resolves media for a page of already-gated posts.
     *
     * <p>Two queries for the whole page regardless of size: one for the links, one for the assets. The
     * ordering of {@code posts_media} is preserved, because a gallery's order is authorship rather than
     * incidental — see {@link PostMediaEntity}.
     */
    private Map<UUID, List<com.nexora.media.api.MediaView>> mediaFor(List<PostEntity> gatedPosts) {
        List<UUID> postIds = gatedPosts.stream()
                .filter(post -> post.getKind() != PostEntity.Kind.TEXT)
                .map(PostEntity::getId)
                .toList();
        if (postIds.isEmpty()) {
            return Map.of();
        }

        List<PostMediaEntity> links = postMedia.findByPostIdIn(postIds);
        if (links.isEmpty()) {
            return Map.of();
        }

        Map<UUID, com.nexora.media.api.MediaView> assetViews = mediaAccess.renderAll(
                links.stream().map(PostMediaEntity::getMediaAssetId).distinct().toList());

        Map<UUID, List<com.nexora.media.api.MediaView>> byPost = new java.util.LinkedHashMap<>();
        for (PostMediaEntity link : links) {
            com.nexora.media.api.MediaView view = assetViews.get(link.getMediaAssetId());
            if (view == null) {
                // The asset was deleted between publishing and this read. An absent slot is the right
                // rendering: an error would take down a post over one missing photo.
                continue;
            }
            byPost.computeIfAbsent(link.getPostId(), key -> new ArrayList<>()).add(view);
        }
        return Map.copyOf(byPost);
    }

    /**
     * The post kind implied by how much media actually attached.
     *
     * <p>Derived rather than accepted from the client, because the client's claim and the outcome can differ —
     * a stale asset id means the post has fewer images than requested, and a {@code GALLERY} carrying one
     * photo renders with gallery chrome and no reason for it.
     */
    private static PostEntity.Kind kindFor(int attachedMediaCount) {
        return switch (attachedMediaCount) {
            case 0 -> PostEntity.Kind.TEXT;
            case 1 -> PostEntity.Kind.IMAGE;
            default -> PostEntity.Kind.GALLERY;
        };
    }

    private PostView viewOf(NexoraPrincipal viewer, PostEntity post,
                            List<PostEntityRef> spans, AccountDirectory.Account cachedAuthor) {
        // Single-post path: one extra query each for the viewer's own reaction and bookmark. Acceptable here
        // because it is one post; the list path batches both.
        boolean anonymous = viewer == null || viewer.isAnonymous();
        String ownReaction = anonymous
                ? null
                : reactions.ownReactionsAmong(viewer.userId(),
                        com.nexora.reactions.api.ReactionTarget.POST,
                        java.util.Set.of(post.getId())).get(post.getId());
        boolean saved = !anonymous && bookmarks.find(viewer.userId(), post.getId()).isPresent();
        PollView poll = post.getKind() == PostEntity.Kind.POLL
                ? polls.forPost(post.getId(), anonymous ? null : viewer.userId()).orElse(null)
                : null;
        return viewOf(viewer, post, spans, cachedAuthor, ownReaction, saved,
                mediaFor(List.of(post)).getOrDefault(post.getId(), List.of()),
                poll,
                sharedPostFor(viewer, post));
    }

    /**
     * Resolves the embedded original for a repost or a quote, re-gated for this viewer.
     *
     * <p>The gate is the point. A quote can name a post the viewer may not see — friends-only, since deleted,
     * or by an account that has since blocked them — and in every one of those cases this returns
     * {@link PostView.SharedPost#unavailable}, which carries nothing but the id. Skipping the gate here would
     * make quoting a general-purpose way to relay private posts to anybody, without the original author ever
     * being able to tell.
     *
     * <p>One post, so one query. The batch path resolves originals for a whole page in two.
     */
    private PostView.SharedPost sharedPostFor(NexoraPrincipal viewer, PostEntity post) {
        UUID originalId = post.getOriginalPostId();
        if (originalId == null) {
            return null;
        }
        Optional<PostEntity> original = posts.findLive(originalId);
        if (original.isEmpty() || visibility.decide(viewer, original.get()).isDenied()) {
            return PostView.SharedPost.unavailable(originalId);
        }
        return sharedViewOf(original.get(),
                mediaFor(List.of(original.get())).getOrDefault(originalId, List.of()));
    }

    /** Builds the compact embedded view of an already-gated original. */
    private PostView.SharedPost sharedViewOf(PostEntity original,
                                             List<com.nexora.media.api.MediaView> media) {
        AccountDirectory.Account author = accounts.findById(original.getAuthorId()).orElse(null);
        return PostView.SharedPost.of(
                original.getId(),
                original.getAuthorId(),
                author == null ? null : author.handle(),
                author == null ? null : author.displayName(),
                original.getKind().name(),
                original.getBody(),
                media,
                original.getCreatedAt());
    }

    private PostView viewOf(NexoraPrincipal viewer, PostEntity post, List<PostEntityRef> spans,
                            AccountDirectory.Account cachedAuthor, String ownReaction,
                            boolean viewerBookmarked,
                            List<com.nexora.media.api.MediaView> media,
                            PollView poll,
                            PostView.SharedPost originalPost) {
        AccountDirectory.Account author = cachedAuthor != null
                ? cachedAuthor
                : accounts.findById(post.getAuthorId()).orElse(null);

        boolean own = viewer != null && !viewer.isAnonymous()
                && viewer.userId().equals(post.getAuthorId());

        return new PostView(
                post.getId(),
                post.getAuthorId(),
                author == null ? null : author.handle(),
                author == null ? null : author.displayName(),
                post.getKind().name(),
                post.getBody(),
                post.getAudience().name(),
                post.getReplySettings().name(),
                post.isAllowReshare(),
                spans.stream()
                        .map(span -> new PostView.EntitySpan(
                                span.getKind().name(),
                                span.getOffsetStart(),
                                span.getOffsetEnd(),
                                span.getTargetUserId(),
                                span.getHashtag(),
                                span.getUrl(),
                                span.isResolved()))
                        .toList(),
                media,
                post.getLocationName(),
                post.getFeeling(),
                post.getLanguage(),
                post.getReactionCount(),
                post.getCommentCount(),
                post.getShareCount(),
                ownReaction,
                viewerBookmarked,
                canReply(viewer, post, own),
                own,
                post.getEditedAt(),
                post.getCreatedAt(),
                poll,
                originalPost);
    }

    /**
     * Whether this viewer may reply, from the post's own reply settings.
     *
     * <p>Computed server-side so a client never renders a reply box that would be refused. {@code MENTIONED}
     * is resolved against the stored spans rather than by re-scanning the body, because the spans already
     * record which mentions actually resolved.
     */
    private boolean canReply(NexoraPrincipal viewer, PostEntity post, boolean own) {
        if (own) {
            return true;
        }
        if (viewer == null || viewer.isAnonymous()) {
            return false;
        }
        Relationship relationship = privacy.relationshipFor(viewer, post.getAuthorId());
        if (relationship.blocked()) {
            return false;
        }
        return switch (post.getReplySettings()) {
            case EVERYONE -> true;
            case FOLLOWERS -> relationship.viewerFollowsTarget();
            case FRIENDS -> relationship.friends();
            case MENTIONED -> entities.findByPostId(post.getId()).stream()
                    .anyMatch(span -> span.getKind() == PostEntityRef.Kind.MENTION
                            && viewer.userId().equals(span.getTargetUserId()));
            case NO_ONE -> false;
        };
    }

    private void persistCustomAudience(UUID postId, NexoraPrincipal author, List<UUID> userIds) {
        customAudience.deleteAll(
                customAudience.findMemberIds(postId).stream()
                        .map(userId -> new CustomAudienceMemberEntity(postId, userId))
                        .toList());

        if (userIds == null || userIds.isEmpty()) {
            // An empty custom audience is legitimate and means nobody. Not silently widened.
            log.debug("Post {} has a CUSTOM audience with no members; it is visible to its author only",
                    postId);
            return;
        }

        // Deduplicated, self excluded (the author always sees their own post), capped so a "custom"
        // audience cannot become a mailing list.
        List<CustomAudienceMemberEntity> members = userIds.stream()
                .filter(java.util.Objects::nonNull)
                .distinct()
                .filter(userId -> !userId.equals(author.userId()))
                .limit(500)
                .map(userId -> new CustomAudienceMemberEntity(postId, userId))
                .toList();
        customAudience.saveAll(members);
    }

    private void requireAuthor(NexoraPrincipal actor, PostEntity post) {
        if (!post.getAuthorId().equals(actor.userId())) {
            // 404, not 403. Confirming that a post exists but belongs to someone else is a disclosure,
            // and the id space is guessable enough to matter.
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
    }

    /**
     * Normalises a body without changing what the user wrote.
     *
     * <p>Trims surrounding whitespace and collapses runs of more than two blank lines. Deliberately does
     * <b>not</b> normalise Unicode, strip zero-width characters, or fold case: those change the text, and
     * a body is the user's words. Abuse-shaped Unicode is a moderation signal, not something to silently
     * rewrite.
     */
    private static String normaliseBody(String body) {
        if (body == null) {
            return null;
        }
        return body.strip().replaceAll("\n{3,}", "\n\n");
    }

    /**
     * @param audience  null means "use the author's default post audience"
     * @param customAudienceUserIds only read when {@code audience} resolves to {@code CUSTOM}
     * @param mediaAssetIds already-uploaded asset ids, in the author's display order. Ids that are stale,
     *                      deleted or already attached elsewhere are dropped rather than failing the post — a
     *                      composer retry must not lose the text somebody wrote. An asset belonging to another
     *                      account is refused, because that is not a stale id
     */
    public record CreatePostCommand(
            String body,
            Audience audience,
            PostEntity.ReplySettings replySettings,
            boolean allowReshare,
            String language,
            List<UUID> customAudienceUserIds,
            List<UUID> mediaAssetIds,
            PollService.CreatePollCommand poll
    ) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "CreatePostCommand[audience=%s, replySettings=%s, media=%d, poll=%s]"
                    .formatted(audience, replySettings,
                            mediaAssetIds == null ? 0 : mediaAssetIds.size(),
                            poll != null);
        }
    }
}
