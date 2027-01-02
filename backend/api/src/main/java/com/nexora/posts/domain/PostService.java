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
import com.nexora.platform.security.Permission;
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
@org.springframework.boot.context.properties.EnableConfigurationProperties(PostSchedulingProperties.class)
public class PostService implements com.nexora.posts.api.PostComposition,
        com.nexora.posts.api.PagePerformance {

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
    private final com.nexora.reactions.api.ViewerReactions reactions;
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
    /**
     * The community port.
     *
     * <p>A new dependency direction: {@code posts} did not previously know about {@code communities}. It is
     * one-way and stays that way — {@code communities} imports nothing from {@code posts}, so there is no cycle
     * for {@code ModuleBoundaryArchTest} to catch. {@code MODULE_BOUNDARIES.md} §4 has been updated to say so,
     * because its table previously declared the opposite direction on the strength of an integration that was
     * only ever planned.
     */
    private final com.nexora.communities.api.CommunityAccess communities;
    /**
     * The pages port.
     *
     * <p>One-way, like {@code communities} above: {@code pages} imports nothing from {@code posts}, so
     * {@code ModuleBoundaryArchTest} has no cycle to catch. Used for two things and nothing else — deciding
     * whether an account may publish as a page, and resolving the byline of a post one already did.
     *
     * <p>Note what it is <em>not</em> used for: the privacy gate. A page post is {@code PUBLIC} by construction
     * ({@code posts_post_page_is_public}), so no page-shaped stage is added to the evaluator and there is no
     * second place for a visibility rule to live.
     */
    private final com.nexora.pages.api.PageAccess pages;
    private final Clock clock;
    /** Limits with runtime overrides applied; read through {@link #limits()} at the point of use. */
    private final com.nexora.platform.config.EffectiveLimits effectiveLimits;
    /** The hashtag registry, written at each publication so trending and follows have rows to join. */
    private final com.nexora.posts.infrastructure.HashtagStore hashtags;
    /** Blocks between a profile's owner and the authors on their tagged tab. */
    private final com.nexora.socialgraph.api.SocialGraph socialGraph;
    private final com.nexora.platform.pagination.SignedCursor cursors;
    private final PostSchedulingProperties scheduling;
    /** Write-time link reputation: BLOCKED refuses, SUSPICIOUS is allowed, flagged and demoted. */
    private final com.nexora.platform.security.LinkGuard linkGuard;
    private final org.springframework.beans.factory.ObjectProvider<
            com.nexora.platform.security.signal.SecuritySignals> signals;
    /** Unfurled first links, read after the gate for the posts a page actually shows. */
    private final com.nexora.posts.infrastructure.LinkPreviewStore linkPreviews;
    /** Re-queues the first link when an edit changes the body. Creation is queued from {@code PostCreated}. */
    private final LinkPreviewEnqueuer linkPreviewQueue;

    public PostService(PostRepository posts,
                       PostEntityRefRepository entities,
                       CustomAudienceMemberRepository customAudience,
                       com.nexora.posts.infrastructure.PostMediaRepository postMedia,
                       PostEntityExtractor extractor,
                       PrivacyDecisionService privacy,
                       VisibilityEvaluator evaluator,
                       PostVisibility visibility,
                       AccountDirectory accounts,
                       com.nexora.reactions.api.ViewerReactions reactions,
                       com.nexora.media.api.MediaAccess mediaAccess,
                       com.nexora.moderation.api.RestrictionCheck restrictions,
                       com.nexora.posts.infrastructure.BookmarkRepository bookmarks,
                       PollService polls,
                       RateLimiter rateLimiter,
                       DomainEventPublisher events,
                       com.nexora.communities.api.CommunityAccess communities,
                       com.nexora.pages.api.PageAccess pages,
                       Clock clock,
                       NexoraProperties properties,
                          com.nexora.platform.config.EffectiveLimits effectiveLimits,
                       com.nexora.posts.infrastructure.HashtagStore hashtags,
                       com.nexora.socialgraph.api.SocialGraph socialGraph,
                       com.nexora.platform.pagination.SignedCursor cursors,
                       PostSchedulingProperties scheduling,
                       com.nexora.platform.security.LinkGuard linkGuard,
                       org.springframework.beans.factory.ObjectProvider<
                               com.nexora.platform.security.signal.SecuritySignals> signals,
                       com.nexora.posts.infrastructure.LinkPreviewStore linkPreviews,
                       LinkPreviewEnqueuer linkPreviewQueue) {
        this.linkPreviews = linkPreviews;
        this.linkPreviewQueue = linkPreviewQueue;
        this.linkGuard = linkGuard;
        this.signals = signals;
        this.hashtags = hashtags;
        this.socialGraph = socialGraph;
        this.cursors = cursors;
        this.scheduling = scheduling;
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
        this.communities = communities;
        this.pages = pages;
        this.clock = clock;
        this.effectiveLimits = effectiveLimits;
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
                && com.nexora.platform.text.LinearScanner.codePointLength(body) > limits().postBodyMaxChars()) {
            // Counted in code points, not chars. A body of 5000 emoji is 5000 characters to a user and
            // 10000 to String.length(), and refusing it as "too long" would be wrong.
            throw NexoraException.validation("body", "TOO_LONG",
                    "Posts can be up to %d characters.".formatted(limits().postBodyMaxChars()));
        }
        // Before anything is claimed or written: a BLOCKED domain refuses the post with LINK_BLOCKED.
        boolean linkSuspicious = body != null && linkGuard.check(body, "post", author.userId()).suspicious();

        // Feeling and location are validated before anything is claimed or written, so a bad value costs the
        // author nothing but the error. Both are refused rather than dropped: a client that sent them meant them.
        String feeling = feelingOrThrow(command.feeling());
        validateLocation(command.location());

        // Scheduling is decided up front for the same reason, and because it changes what happens at the end:
        // a scheduled post raises no event, so nothing is fanned out, indexed or notified until it goes live.
        Instant publishAt = command.scheduledFor();
        if (publishAt != null) {
            requireSchedulable(author, command, publishAt);
        }

        /*
         * Publishing as a page.
         *
         * Resolved before the audience is chosen, because it changes the rule that chooses it, and before the post
         * id is generated so a refusal costs nothing but the rate-limit token.
         *
         * The rate limit and the restriction check above deliberately still key on the operator, not on the page.
         * A suspended account cannot post at all, and a page is not a way around that — otherwise the response to
         * a posting restriction would be to create a page.
         */
        UUID authorPageId = command.authorPageId();

        /*
         * Writing into an event's discussion thread (V1062).
         *
         * Checked before anything else about the post so a refusal costs only the rate-limit token. The event is the
         * container, exactly as a community is, and the standing comes from `events` so the rule lives next to the
         * event's own visibility gate: 404 when the viewer may not see the event (existence is private), 403 when
         * they can see it but have no stake in it — see EventDiscussionStanding for who does.
         *
         * Exclusive with a community and with a page author — a post has one container — and never scheduled: a
         * discussion entry is a reply to what is happening now, and a queued one would publish into a thread whose
         * event may have been cancelled in the meantime. posts_post_event_exclusive refuses the combinations again.
         */
        UUID eventId = command.eventId();
        if (eventId != null) {
            if (command.communityId() != null || authorPageId != null) {
                throw NexoraException.validation("eventId", "EVENT_POST_ELSEWHERE",
                        "A discussion post belongs to its event and nowhere else.");
            }
            if (publishAt != null) {
                throw NexoraException.validation("scheduledFor", "EVENT_POST_SCHEDULED",
                        "Discussion posts can't be scheduled.");
            }
            com.nexora.events.api.EventDiscussionStanding standing = visibility.eventStanding(eventId, author);
            if (!standing.canRead()) {
                throw NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND);
            }
            if (!standing.canPost()) {
                throw new NexoraException(ErrorCode.FORBIDDEN,
                        "Only the hosts, invited guests and people going or interested can post here.");
            }
        }

        if (authorPageId != null) {
            if (command.communityId() != null) {
                // Refused rather than supported. Community membership is held by an account and a page cannot
                // hold one, so the container gate — which reads `author_id` — would admit the post on the
                // strength of the operator's membership and readers would see a brand posting in a community it
                // had never joined. `posts_post_page_not_in_community` refuses it again in the database.
                throw NexoraException.validation("communityId", "PAGE_POST_IN_COMMUNITY",
                        "A page posts to its followers, not into a community.");
            }
            switch (pages.publishAs(authorPageId, author.userId())) {
                case ALLOWED -> {
                    // Fall through to the audience rule below.
                }
                // 404 rather than 403, because a DRAFT page is secret: answering "forbidden" would confirm to
                // anybody holding an id that the page exists. Same refusal `pages` gives for the same page.
                case PAGE_NOT_VISIBLE -> throw NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND);
                // Visible but not theirs to publish from. An ANALYST lands here, which is the role's whole point.
                case NOT_A_PUBLISHER -> throw new NexoraException(ErrorCode.FORBIDDEN);
                // Field-shaped rather than a bare 403: only somebody who holds the role reaches this, the fix is
                // in the page's own settings, and they can perform it. Mirrors PageAuthority.requirePublisher.
                case PAGE_NOT_PUBLISHED -> throw NexoraException.validation("state", "NOT_PUBLISHED",
                        "Publish the page before posting from it.");
            }
            if (command.audience() != null && command.audience() != Audience.PUBLIC) {
                /*
                 * Refused, not narrowed and not widened.
                 *
                 * Every audience below PUBLIC is defined by the *author's* relationship graph, and on a page post
                 * the author is an employee: a FRIENDS page post is a brand announcement visible to one operator's
                 * friends and to nobody else. Silently promoting it to PUBLIC would be worse — a client that
                 * asked for a narrow audience meant it, and quietly publishing to everybody is the one mistake
                 * that cannot be taken back.
                 */
                throw NexoraException.validation("audience", "PAGE_POSTS_ARE_PUBLIC",
                        "Posts from a page are public. A page has followers, not friends.");
            }
        }

        /*
         * The account's standing ceiling narrows the chosen audience. Narrower always wins.
         *
         * A community post that names no audience defaults to PUBLIC rather than to the author's
         * DEFAULT_POST_AUDIENCE, and that is a substantive difference rather than a shortcut.
         *
         * DEFAULT_POST_AUDIENCE is follower-shaped: it answers "who sees what I write on my own timeline", and
         * for most accounts it is FOLLOWERS or narrower. Applied inside a community it produces a post that the
         * community cannot read — the author addressed a room and was heard only by the people in it who already
         * followed them. Posting into a community *is* the audience choice, and the container is what gates it:
         * PUBLIC here means "everyone who can see this community", which in a PRIVATE community is its members
         * and nobody else, because the container stage runs independently of this value.
         *
         * The ceiling below still applies, unchanged. An author who has set a standing FRIENDS ceiling keeps it
         * inside a community, because a ceiling is a rule they set about themselves and joining a community must
         * not silently widen it. A default, unlike a ceiling, is a guess about intent — and in a community the
         * guess is wrong.
         *
         * An explicit audience is always honoured, so an author who genuinely wants a friends-only post inside a
         * community can still send one.
         */
        Audience effective;
        if (authorPageId != null) {
            /*
             * A page post is PUBLIC, and the operator's ceiling does not apply to it.
             *
             * That second half is the substantive decision rather than an omission. POST_VISIBILITY_CEILING is a
             * rule a person set about their own timeline presence — "nothing I write goes wider than my
             * followers" — and applying it here would let one employee's private preference silently narrow
             * everything a brand publishes. The page's own gate is PageState: an unpublished page accepts no
             * content at all, which is the ceiling that belongs to a page.
             *
             * A non-PUBLIC audience was already refused above, so nothing is being overridden here.
             */
            effective = Audience.PUBLIC;
        } else {
            Audience chosen = command.audience() != null
                    ? command.audience()
                    // An event discussion post defaults to PUBLIC for the community reason below: the event is the
                    // audience, and its gate runs independently of this value.
                    : command.communityId() != null || command.eventId() != null
                            ? Audience.PUBLIC
                            : privacy.settingsOf(author.userId())
                                    .audience(PrivacySetting.DEFAULT_POST_AUDIENCE);
            PrivacyLevel ceiling = privacy.settingsOf(author.userId())
                    .level(PrivacySetting.POST_VISIBILITY_CEILING);
            effective = evaluator.effectiveAudience(chosen, ceiling);

            if (effective != chosen) {
                log.debug("Audience narrowed from {} to {} by the author's ceiling {}",
                        chosen, effective, ceiling);
            }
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
                reportDuplicate(author.userId(), simhash, duplicateAuthors);
            }
        }

        /*
         * Community posting.
         *
         * Resolved before the post id is generated so a refusal costs nothing but the rate-limit token, and
         * checked in this order deliberately:
         *
         *   1. the community must admit the author's *reads* — `canReadContent` carries the three-way
         *      visibility rule and the quarantine rule, so a private community answers "no" to a non-member
         *      here exactly as it does everywhere else;
         *   2. the author must be an active member. Reading is not writing: a PUBLIC community is readable by
         *      anybody and writable only by its members;
         *   3. the author must not be banned. That is a separate question from membership and it outlives one —
         *      a banned account has no membership row for check 2 to fail on, so omitting this would let a
         *      banned person post by virtue of having no row to reject.
         *
         * The refusal for 1 is a 404 and for 2 and 3 a 403, mirroring `communities` exactly: whether a private
         * community exists is secret, whereas "you are not a member of this community you can plainly see" is
         * not.
         */
        UUID communityId = command.communityId();
        boolean heldForApproval = false;
        if (communityId != null) {
            if (!communities.canReadContent(communityId, author.userId())) {
                throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
            }
            if (!communities.isActiveMember(communityId, author.userId())) {
                throw new NexoraException(ErrorCode.FORBIDDEN);
            }
            if (communities.isBanned(communityId, author.userId())) {
                throw new NexoraException(ErrorCode.FORBIDDEN);
            }
            // Read the community now, not a projection from an earlier page. Quarantine stops new posts;
            // a missing live container cannot turn a held post into ordinary publication.
            var community = communities.summary(communityId)
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND));
            if (community.quarantined()) {
                throw new NexoraException(ErrorCode.FORBIDDEN);
            }
            heldForApproval = community.postApprovalRequired();
        }

        UUID postId = Uuid7.generate();
        Instant now = clock.instant();
        Instant createdAt = persistedTransitionTime(now);

        // Media is claimed before the post row is written so the kind reflects what was actually attached
        // rather than what was requested. A client sending three asset ids of which one is stale publishes a
        // two-image post, and calling that a GALLERY when only one image survived would be wrong.
        if (hasMedia) {
            for (String assetKind : mediaAccess.kindsOf(command.mediaAssetIds()).values()) {
                if (!VISUAL_ASSET_KINDS.contains(assetKind)) {
                    // Voice notes and documents are message attachments. A post renders media in a gallery, and a
                    // PDF in a photo grid is a broken post. Refused rather than dropped — the author chose it —
                    // and before anything is claimed. MediaAccess.attach refuses them for any non-message target
                    // as well, so this is the friendly error and that is the guarantee.
                    throw NexoraException.validation("mediaAssetIds", "UNSUPPORTED_ATTACHMENT",
                            "Posts can carry photos, videos and GIFs. Send audio and documents in a message.");
                }
            }
        }
        List<UUID> attachedMedia = hasMedia
                ? mediaAccess.attach(author.userId(), com.nexora.media.api.MediaAccess.AttachmentTarget.POST,
                        postId, command.mediaAssetIds())
                : List.of();

        // A short video's companion requires the claimed video even when it has a caption. Preserve the
        // short-video field receipt here, before the ordinary media-only guard can report a missing body.
        if (command.kindOverride() == PostEntity.Kind.SHORT_VIDEO && attachedMedia.isEmpty()) {
            throw NexoraException.validation("mediaAssetId", "NOT_CLAIMABLE",
                    "That upload isn't available. Upload the video again before publishing.");
        }

        // A stale upload may be omitted, but never turn a media-only submission into an empty post.
        if ((body == null || body.isBlank()) && attachedMedia.isEmpty() && !hasPoll) {
            throw NexoraException.validation("body", "REQUIRED", "Write something or add a photo first.");
        }

        /*
         * A poll overrides the media-derived kind. Media alongside a poll was already refused above, so this is
         * not hiding a conflict.
         *
         * `kindOverride` is only ever set by `publishCompanion`, and it is checked last so it cannot be used to
         * turn a poll post into something else. It exists because kindFor() derives IMAGE from one attached
         * asset, and a short video's companion post is not an image post — every read path that branches on
         * `kind` would render it as a photo.
         */
        Map<UUID, String> attachedKinds = attachedMedia.isEmpty() ? Map.of() : mediaAccess.kindsOf(attachedMedia);
        PostEntity.Kind kind = hasPoll ? PostEntity.Kind.POLL : kindFor(attachedMedia.size());
        if (kind == PostEntity.Kind.IMAGE) {
            String only = attachedKinds.get(attachedMedia.getFirst());
            if ("VIDEO".equals(only)) {
                // One attachment and it is a video: a video post, which every reader renders with a player.
                kind = PostEntity.Kind.VIDEO;
            } else if ("GIF".equals(only)) {
                // One attachment and it is a GIF asset — typed from its verified content type by the media
                // pipeline, never from anything the client said. Readers autoplay and loop it.
                kind = PostEntity.Kind.GIF;
            }
        }
        if (!hasPoll && command.kindOverride() != null) {
            kind = command.kindOverride();
        }
        PostEntity.ReplySettings replySettings = command.replySettings() == null
                ? PostEntity.ReplySettings.EVERYONE
                : command.replySettings();

        // Three factories rather than one with two nullable ids, because `community_id` and `author_page_id` are
        // both `updatable = false` and must be set at construction, and because the initial state differs. See
        // PostEntity.publishToCommunity and PostEntity.publishAsPage. The page and community cases are mutually
        // exclusive — refused above, and again by posts_post_page_not_in_community — so the branch is total.
        PostEntity post;
        if (authorPageId != null) {
            post = PostEntity.publishAsPage(postId, author.userId(), authorPageId, kind, body, effective,
                    replySettings, command.allowReshare(), command.language(), simhash, createdAt);
        } else if (eventId != null) {
            post = PostEntity.publishToEvent(postId, author.userId(), kind, body, effective, replySettings,
                    command.allowReshare(), command.language(), simhash, eventId, createdAt);
        } else if (communityId == null) {
            post = PostEntity.publish(postId, author.userId(), kind, body, effective, replySettings,
                    command.allowReshare(), command.language(), simhash, createdAt);
        } else {
            post = PostEntity.publishToCommunity(postId, author.userId(), kind, body, effective,
                    replySettings, command.allowReshare(), command.language(), simhash,
                    communityId, heldForApproval, createdAt);
        }

        applyLocation(post, command.location());
        post.setFeeling(feeling);
        post.setLinkSuspicious(linkSuspicious);
        if (publishAt != null) {
            post.holdUntil(publishAt);
        }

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

        /*
         * Appended to the outbox in this transaction, so the post and the intent to fan it out commit together.
         * Fan-out then happens after the drain worker picks the row up, which is why creating a post is fast
         * regardless of how many followers the author has.
         *
         * A post held for a community's approval raises NO event, and that is the load-bearing half of the
         * approval feature rather than an optimisation. `PostCreated` is consumed by feed fan-out, the search
         * indexer and the notification pipeline; raising it here would materialise the post into every member's
         * timeline, index it, and notify everybody it mentioned — all before a moderator had seen it. The
         * approval raises the event instead, so "awaiting review" genuinely means nothing has happened yet.
         *
         * An event discussion post (V1062) raises no PostCreated either, by design rather than by omission: it is a
         * message in one event's thread, and fanning it into the author's followers' home feeds, the search index
         * and trending hashtags would show "see you all at 7" out of context to people outside the event. It lives
         * on the event; the gate would withhold it elsewhere anyway, so leaving it out of those surfaces avoids a
         * feed of withheld holes.
         */
        if (!heldForApproval && publishAt == null && eventId == null) {
            // Flushed first: the spans above were saved through JPA, which defers the INSERT, while
            // registerUsage is a JDBC INSERT … SELECT over posts_entity in this same transaction. Without the
            // flush it selects nothing, so posts_hashtag.post_count never moved at publication — found by
            // smoke-growth.sh, where a tag with two posts reported postCount 0.
            entities.flush();
            hashtags.registerUsage(postId, now);
            events.publish(new PostCreated(
                    Uuid7.generate(), postId, author.userId(), effective, extraction.notifiable(),
                    communityId, authorPageId, post.getCreatedAt(), clock.instant()));

            // The counter moves with visibility, not with creation. A held post does not count toward "how much
            // is here", because it is not here yet — approving it is what increments.
            if (communityId != null) {
                communities.adjustPostCount(communityId, 1);
            }
        }

        if (communityId != null) {
            // The same transaction, after the post/media/counter writes. For a published post the
            // counter already acquired the community row; held submissions also take the current lock.
            posts.flush();
            communities.requireGrowthOpenForUpdate(communityId);
        }

        log.info("{} post {} by {}{} with audience {}{} ({} entit(ies), {} mention(s) to notify, "
                        + "{} media asset(s))",
                publishAt != null ? "Scheduled for " + publishAt + ":"
                        : heldForApproval ? "Held for approval:" : "Published",
                postId, author.userId(),
                // Logged, unlike in the projection, and deliberately both: the operator is what an incident
                // review needs and the page is what makes the log line legible. Neither is user content.
                authorPageId == null ? "" : " as page " + authorPageId,
                effective,
                communityId == null ? "" : " in community " + communityId,
                extraction.spans().size(), extraction.notifiable().size(), attachedMedia.size());
        if (heldForApproval) {
            // Detected at submission: a held post nobody can decide. The returned view tells the author when the
            // blocks are their own; otherwise this line is the only trace (CommunityModerationRouter).
            CommunityModerationRouter.Route route = communityReviewRoute(post);
            if (route.stuck()) {
                log.info("Held post {} in community {} has no moderator outside a block with its author ({})",
                        postId, communityId, route);
            }
        }

        return viewOf(author, post, extraction.spans(), null);
    }

    // ------------------------------------------------------------------ page posts

    /**
     * A page's posts, newest first.
     *
     * <p>Gated on the page's own visibility before anything is read, so a {@code DRAFT} page answers
     * {@code PAGE_NOT_FOUND} rather than returning an empty list — an empty list would confirm the page exists,
     * which is the one thing {@code DRAFT} is for. {@link com.nexora.pages.api.PageAccess#summary} already
     * encodes that rule, so this does not re-derive it.
     *
     * <p>The per-post gate in {@link #project} still runs and is not redundant, even though every page post is
     * {@code PUBLIC} by construction: it is what applies the moderation label, so a page post removed by
     * moderation disappears from the page's timeline exactly as it disappears from a feed. Skipping it here on the
     * grounds that the audience stage cannot refuse anything would leave one surface where a taken-down post is
     * still readable.
     *
     * <p>A page's own role holders see the same list as everybody else. There is deliberately no
     * publisher-visible extra: a page post has no draft or pending state — {@code posts_post_page_is_public} and
     * {@code posts_post_page_not_in_community} between them leave no room for one — so there is nothing for a
     * privileged view to show.
     *
     * @throws NexoraException {@code PAGE_NOT_FOUND} when the page is absent, deleted or not published
     */
    @Transactional(readOnly = true)
    public List<PostView> pageTimeline(NexoraPrincipal viewer, UUID pageId, Instant before, int limit) {
        if (pages.summary(pageId).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND);
        }
        int size = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        return project(viewer, posts.findPageTimeline(pageId, before, Limit.of(size)));
    }

    static final String PAGE_TIMELINE_ENDPOINT = "posts.page.timeline";
    static final int PAGE_TIMELINE_SCAN_MAX = 500;
    private static final int PAGE_TIMELINE_SCAN_BATCH = 50;

    /** Stable additive signed continuation. The cursor never contains a withheld post's ID or timestamp. */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<PostView> pageTimelinePage(
            NexoraPrincipal viewer, UUID pageId, String cursor, int limit) {
        if (pages.summary(pageId).filter(page -> pageId.equals(page.pageId())).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND);
        }
        consumeListBudget(viewer);
        int size = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        UUID viewerId = viewerIdOf(viewer);
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash(pageId);
        var after = cursors.decode(cursor, viewerId, PAGE_TIMELINE_ENDPOINT, filter);
        Instant scanAt = after.map(value -> com.nexora.platform.pagination.CursorKeys.instant(value.sortKey())).orElse(null);
        UUID scanId = after.map(com.nexora.platform.pagination.Cursor::lastId).orElse(null);
        List<PostView> visible = new ArrayList<>(size + 1);
        int scanned = 0;
        while (scanned < PAGE_TIMELINE_SCAN_MAX) {
            int take = Math.min(PAGE_TIMELINE_SCAN_BATCH, PAGE_TIMELINE_SCAN_MAX - scanned);
            List<PostEntity> fetched = scanId == null
                    ? posts.findPageTimelineKeysetFirst(pageId, take + 1)
                    : posts.findPageTimelineKeysetAfter(pageId, scanAt, scanId, take + 1);
            boolean more = fetched.size() > take;
            List<PostEntity> window = more ? fetched.subList(0, take) : fetched;
            if (window.isEmpty()) {
                return com.nexora.platform.pagination.Page.last(visible);
            }
            List<PostView> hydrated = hydrateOrdered(viewer, window.stream().map(PostEntity::getId).toList());
            // A page taken down during hydration has no byline. Never return its body on this page timeline.
            if (hydrated.stream().anyMatch(item -> item.authorPage() == null
                    || !pageId.equals(item.authorPage().pageId()))) {
                throw NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND);
            }
            visible.addAll(hydrated);
            if (visible.size() > size) {
                return pageTimelineContinuation(visible.subList(0, size), viewerId, filter);
            }
            if (!more) {
                return com.nexora.platform.pagination.Page.last(visible);
            }
            // Raw boundary is local to this bounded scan, never a client continuation.
            PostEntity last = window.get(window.size() - 1);
            scanAt = last.getCreatedAt();
            scanId = last.getId();
            scanned += window.size();
        }
        if (visible.isEmpty()) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return pageTimelineContinuation(visible, viewerId, filter);
    }

    private com.nexora.platform.pagination.Page<PostView> pageTimelineContinuation(
            List<PostView> items, UUID viewerId, String filter) {
        PostView last = items.get(items.size() - 1);
        return com.nexora.platform.pagination.Page.of(items, cursors.encode(
                new com.nexora.platform.pagination.Cursor(last.createdAt().toString(), last.id(),
                        viewerId, PAGE_TIMELINE_ENDPOINT, filter, clock.instant())));
    }

    // ------------------------------------------------------------------ community posts

    /**
     * A community's posts, newest first.
     *
     * <p>Gated twice and both are necessary. The container check here refuses the whole page for a viewer the
     * community does not admit, so a non-member of a private community gets the community's own {@code 404}
     * rather than an empty list — an empty list would confirm the community exists. Then {@link #project}
     * re-applies the full gate per post, which is what enforces each author's own audience: a member of a
     * community still does not see a post its author addressed to their close friends.
     *
     * <p>Served by the {@code posts_post_community_feed_idx} index from {@code V1005}, whose predicate already
     * carries {@code state = 'PUBLISHED'} — so a post awaiting approval is not merely filtered out here, it is
     * not in the index this reads.
     *
     * @throws NexoraException {@code COMMUNITY_NOT_FOUND} when the community does not admit this viewer
     */
    @Transactional(readOnly = true)
    public List<PostView> communityTimeline(NexoraPrincipal viewer, UUID communityId, Instant before,
                                            int limit) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        if (!communities.canReadContent(communityId, viewerId)) {
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        int size = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        return project(viewer, posts.findCommunityTimeline(communityId, before, Limit.of(size)));
    }

    static final String COMMUNITY_TIMELINE_ENDPOINT = "posts.community.timeline.v1";
    static final int COMMUNITY_TIMELINE_SCAN_MAX = 500;
    private static final int COMMUNITY_TIMELINE_SCAN_BATCH = 50;

    /** Same container and per-post projection as the legacy timeline, with precise visible-row continuation. */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<PostView> communityTimelinePage(
            NexoraPrincipal viewer, UUID communityId, String cursor, int limit) {
        UUID viewerId = viewerIdOf(viewer);
        if (!communities.canReadContent(communityId, viewerId)) {
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        consumeListBudget(viewer);
        int size = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash(communityId);
        var after = cursors.decode(cursor, viewerId, COMMUNITY_TIMELINE_ENDPOINT, filter);
        Instant scanAt = after.map(value -> com.nexora.platform.pagination.CursorKeys.instant(value.sortKey())).orElse(null);
        UUID scanId = after.map(com.nexora.platform.pagination.Cursor::lastId).orElse(null);
        List<PostView> visible = new ArrayList<>(size + 1);
        int scanned = 0;
        List<UUID> scope = List.of(communityId);
        while (scanned < COMMUNITY_TIMELINE_SCAN_MAX) {
            int take = Math.min(COMMUNITY_TIMELINE_SCAN_BATCH, COMMUNITY_TIMELINE_SCAN_MAX - scanned);
            List<PostEntity> fetched = scanId == null
                    ? posts.findCommunitiesFirstPage(scope, Limit.of(take + 1))
                    : posts.findCommunitiesKeysetBefore(scope, scanAt, scanId, take + 1);
            boolean more = fetched.size() > take;
            List<PostEntity> window = more ? fetched.subList(0, take) : fetched;
            if (window.isEmpty()) {
                return com.nexora.platform.pagination.Page.last(visible);
            }
            visible.addAll(project(viewer, window));
            if (visible.size() > size) {
                return communityTimelineContinuation(visible.subList(0, size), viewerId, filter);
            }
            if (!more) {
                return com.nexora.platform.pagination.Page.last(visible);
            }
            // Scan an internal raw tuple only; a client continuation always anchors a returned PostView.
            PostEntity last = window.getLast();
            scanAt = last.getCreatedAt();
            scanId = last.getId();
            scanned += window.size();
        }
        if (visible.isEmpty()) {
            // More candidates might exist, but there is no returned row to anchor a continuation.
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return communityTimelineContinuation(visible, viewerId, filter);
    }

    private com.nexora.platform.pagination.Page<PostView> communityTimelineContinuation(
            List<PostView> items, UUID viewerId, String filter) {
        PostView last = items.getLast();
        return com.nexora.platform.pagination.Page.of(items, cursors.encode(
                new com.nexora.platform.pagination.Cursor(last.createdAt().toString(), last.id(),
                        viewerId, COMMUNITY_TIMELINE_ENDPOINT, filter, clock.instant())));
    }

    /**
     * Posts awaiting a moderator's decision in one community, oldest first.
     *
     * <p>Oldest first, unlike every other post list in this product: a queue is work, and the author who has
     * waited longest should be decided first. Same ordering the community's join-request queue uses.
     *
     * <p>Moderator-only, and the refusal shape follows {@code communities} exactly — {@code 404} when the
     * community's existence is secret to this caller, {@code 403} when they can see it but do not moderate it.
     *
     * <h2>Projected as a review, not as a read</h2>
     * This page goes through {@link #project} with the container authority raised to
     * {@link com.nexora.privacy.api.CommunityGate#MODERATES}, which suppresses the audience and ceiling stages
     * for these rows only.
     *
     * <p>That is a correction rather than a convenience, and the comment that stood here previously said the
     * opposite — that the queue "is not an exemption from the gate" — while describing behaviour that made the
     * feature unusable. Projected as an ordinary read, a held post is filtered out of this queue whenever the
     * author's audience or standing ceiling does not happen to admit the moderator. Since the audience of a
     * community post is whatever the author's default is, that is the common case, not the edge: the queue reads
     * as empty, the post is invisible on every timeline including its author's, nothing errors, and it stays
     * {@code PENDING_APPROVAL} for ever. It was caught by a browser test where the composer confirmed "sent for
     * review" and the moderator's queue then said "no posts waiting".
     *
     * <p>What still applies: blocks, author account state, deletion, and safety labels. So a held post whose
     * author has since blocked the moderator is still withheld — that one really is not an exemption, and it
     * fails safe, because the post stays invisible to everybody rather than becoming readable.
     *
     * @throws NexoraException {@code COMMUNITY_NOT_FOUND}, {@code FORBIDDEN}
     */
    @Transactional(readOnly = true)
    public List<PostView> communityApprovalQueue(NexoraPrincipal viewer, UUID communityId, int limit) {
        requireCommunityModerator(viewer, communityId);
        int size = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        return project(viewer, posts.findCommunityPending(communityId, Limit.of(size)), true);
    }

    /**
     * Approves a held post, publishing it.
     *
     * <p>This is where the deferred {@code PostCreated} is finally raised, which is what makes the approval real:
     * fan-out, search indexing and mention notifications all happen now rather than at compose time. The event
     * carries the post's original {@code createdAt} rather than the approval time, so an approved post sorts into
     * timelines where its author wrote it — a post held for two days should not appear as though it were written
     * two days late, and the alternative would reorder the queue's output by how quickly a moderator worked.
     *
     * <p>Idempotent. {@link PostEntity#approve()} reports whether it performed the transition, and everything
     * with an external effect hangs off that — so a moderator double-tapping a stale queue row does not fan the
     * post out twice or double-count it.
     *
     * @throws NexoraException {@code COMMUNITY_NOT_FOUND}, {@code FORBIDDEN}, {@code POST_NOT_FOUND}
     */
    @Transactional
    public void approveCommunityPost(NexoraPrincipal moderator, UUID communityId, UUID postId) {
        requireCommunityModerator(moderator, communityId);

        PostEntity post = lockedCommunityPost(communityId, postId);
        requireNotBlockedWithAuthor(moderator, post);

        if (!post.approve()) {
            // Already published — another moderator got there first, or this is a double tap. Not an error: the
            // desired state has been reached, and a 409 here would make a queue with two moderators noisy.
            log.debug("Post {} in community {} was already published", postId, communityId);
            return;
        }
        posts.save(post);

        List<UUID> notifiable = entities.findByPostIdIn(List.of(postId)).stream()
                .filter(span -> span.getTargetUserId() != null)
                .map(com.nexora.posts.domain.PostEntityRef::getTargetUserId)
                .filter(target -> !target.equals(post.getAuthorId()))
                .distinct()
                .toList();

        // No page on an approved community post: posts_post_page_not_in_community means a page post can never be
        // held for approval, so there is no page id for this path to carry.
        hashtags.registerUsage(postId, clock.instant());
        events.publish(new PostCreated(
                Uuid7.generate(), postId, post.getAuthorId(), post.getAudience(), notifiable,
                communityId, null, post.getCreatedAt(), clock.instant()));
        communities.adjustPostCount(communityId, 1);
        posts.flush();
        communities.requireGrowthOpenForUpdate(communityId);

        log.info("Post {} in community {} approved by {}", postId, communityId, moderator.userId());
    }

    /**
     * Rejects a held post.
     *
     * <p>Implemented as a delete rather than a third state, because a rejected post has no reader: it never
     * became visible, so there is nothing for the author to appeal about the *content* being shown. A
     * {@code REJECTED} state would be a row nothing ever reads again, and the moderation log in
     * {@code communities} is where the decision is recorded.
     *
     * <p>The author is not notified, matching how a denied join request works: a rejection notice is a prompt to
     * repost, and the community's own moderators can see the decision in their log. The post does leave the
     * author's own pending list, which is how they find out.
     *
     * @throws NexoraException {@code COMMUNITY_NOT_FOUND}, {@code FORBIDDEN}, {@code POST_NOT_FOUND}
     */
    @Transactional
    public void rejectCommunityPost(NexoraPrincipal moderator, UUID communityId, UUID postId) {
        requireCommunityModerator(moderator, communityId);

        PostEntity post = lockedCommunityPost(communityId, postId);
        if (!post.isPendingApproval()) {
            // Already decided: 404, just like a wrong community, rather than exposing the terminal state.
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
        requireNotBlockedWithAuthor(moderator, post);

        post.softDelete(clock.instant());
        posts.save(post);

        // No counter change: a held post was never counted, so rejecting it has nothing to decrement.
        log.info("Post {} in community {} rejected by {}", postId, communityId, moderator.userId());
    }

    /** The exact community's live row is locked before the entity is first loaded. PostgreSQL rechecks the
     * predicate after a competing transaction commits; a rejected/withdrawn row therefore cannot be approved
     * from a stale pending snapshot. A committed approval is still an idempotent success on the approve route.
     */
    private PostEntity lockedCommunityPost(UUID communityId, UUID postId) {
        if (posts.lockCommunityPost(communityId, postId).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
        return posts.findLive(postId)
                .filter(post -> communityId.equals(post.getCommunityId()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
    }

    /**
     * The caller's own posts awaiting approval, across every community.
     *
     * <p>Exists so a community with approval switched on does not look like it silently discards posts. Without
     * it an author writes something, sees nothing appear anywhere, and reasonably concludes the post was lost.
     */
    @Transactional(readOnly = true)
    public List<PostView> myPendingPosts(NexoraPrincipal author, int limit) {
        int size = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        return project(author, posts.findAuthorPending(author.userId(), Limit.of(size)));
    }

    /**
     * Requires moderator authority in a community, shaping the refusal the way {@code communities} does.
     *
     * <p>{@code 404} when the community's existence is secret to this caller and {@code 403} when it is not.
     * Deriving it from {@code canReadContent} plus {@code roleOf} rather than adding a method to
     * {@code CommunityAccess} keeps the port read-shaped, and the two questions are exactly the ones the port
     * already answers.
     */
    private void requireCommunityModerator(NexoraPrincipal actor, UUID communityId) {
        UUID actorId = actor == null || actor.isAnonymous() ? null : actor.userId();
        if (!communities.canReadContent(communityId, actorId)) {
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        boolean moderates = actorId != null
                && communities.roleOf(communityId, actorId)
                        .filter(com.nexora.communities.api.CommunityRole::canModerate)
                        .isPresent();
        if (!moderates) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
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
                .filter(post -> !post.isScheduled())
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
                        > limits().postBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Posts can be up to %d characters.".formatted(limits().postBodyMaxChars()));
        }
        boolean quoteLinkSuspicious = isQuote && linkGuard.check(quoteBody, "post", author.userId()).suspicious();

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
            posts.lockPlainRepost(author.userId(), originalId);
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
        Instant now = persistedTransitionTime(clock.instant());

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
        share.setLinkSuspicious(quoteLinkSuspicious);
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

        // No community on a reshare, deliberately. A repost is the caller's own post on their own timeline, and
        // resharing *into* a community would need its own membership check, its own approval routing and its own
        // answer to whether it counts toward the community's post count. That is a feature rather than a
        // parameter, and threading `communityId` through here would half-build it.
        // No page on a reshare either, and for a reason of its own rather than by omission: resharing as a page
        // is a distinct feature — it needs the publish gate, the page's own audience rule and an answer to whether
        // the reshare counts toward the page's engagement or the original author's. Threading the id through here
        // would half-build it, so a reshare is always by the account, including when the original was by a page.
        events.publish(new PostCreated(
                Uuid7.generate(), postId, author.userId(), effective,
                isQuote ? extractNotifiable(spans) : List.of(),
                null, null, share.getCreatedAt(), clock.instant()));
        events.publish(new com.nexora.posts.api.PostEvents.PostReposted(
                Uuid7.generate(), postId, originalId, author.userId(), isQuote, clock.instant()));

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

        posts.lockPlainRepost(author.userId(), originalId);
        posts.findRepostByForUpdate(author.userId(), originalId).ifPresent(repost -> {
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
        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());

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

    private static final String AUTHOR_TIMELINE_ENDPOINT = "posts.author.timeline.v1";
    private static final String OWN_TIMELINE_ENDPOINT = "posts.own.timeline.v1";
    static final int AUTHOR_TIMELINE_SCAN_MAX = 500;
    private static final int AUTHOR_TIMELINE_SCAN_BATCH = 50;

    /** Signed public/enriched profile timeline with exactly the legacy profile and post gates. */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<PostView> authorTimelinePage(
            NexoraPrincipal viewer, UUID authorId, String cursor, int limit) {
        return authorTimelinePage(viewer, authorId, cursor, limit, AUTHOR_TIMELINE_ENDPOINT);
    }

    /** The caller's own published content, including their published Page posts, with an independent cursor. */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<PostView> ownTimelinePage(
            NexoraPrincipal actor, String cursor, int limit) {
        return authorTimelinePage(actor, actor.userId(), cursor, limit, OWN_TIMELINE_ENDPOINT);
    }

    private com.nexora.platform.pagination.Page<PostView> authorTimelinePage(
            NexoraPrincipal viewer, UUID authorId, String cursor, int limit, String endpoint) {
        PrivacyDecision profileGate = privacy.canViewProfile(viewer, authorId);
        if (profileGate.isDenied()) {
            profileGate.enforce();
        }
        consumeListBudget(viewer);
        int size = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        UUID viewerId = viewerIdOf(viewer);
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash(authorId);
        var after = cursors.decode(cursor, viewerId, endpoint, filter);
        Instant scanAt = after.map(value -> com.nexora.platform.pagination.CursorKeys.instant(value.sortKey())).orElse(null);
        UUID scanId = after.map(com.nexora.platform.pagination.Cursor::lastId).orElse(null);
        List<PostView> visible = new ArrayList<>(size + 1);
        int scanned = 0;
        while (scanned < AUTHOR_TIMELINE_SCAN_MAX) {
            int take = Math.min(AUTHOR_TIMELINE_SCAN_BATCH, AUTHOR_TIMELINE_SCAN_MAX - scanned);
            List<PostEntity> fetched = scanId == null
                    ? posts.findAuthorTimelineKeysetFirst(authorId, take + 1)
                    : posts.findAuthorTimelineKeysetAfter(authorId, scanAt, scanId, take + 1);
            boolean more = fetched.size() > take;
            List<PostEntity> window = more ? fetched.subList(0, take) : fetched;
            if (window.isEmpty()) {
                return com.nexora.platform.pagination.Page.last(visible);
            }
            // Preserve the existing projection, including Page bylines and isOwn for the operator.
            visible.addAll(project(viewer, window));
            if (visible.size() > size) {
                return authorTimelineContinuation(visible.subList(0, size), viewerId, filter, endpoint);
            }
            if (!more) {
                return com.nexora.platform.pagination.Page.last(visible);
            }
            PostEntity last = window.getLast();
            scanAt = last.getCreatedAt();
            scanId = last.getId();
            scanned += window.size();
        }
        if (visible.isEmpty()) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return authorTimelineContinuation(visible, viewerId, filter, endpoint);
    }

    private com.nexora.platform.pagination.Page<PostView> authorTimelineContinuation(
            List<PostView> items, UUID viewerId, String filter, String endpoint) {
        // Raw scan positions remain internal; only a returned visible row anchors a client cursor.
        PostView last = items.getLast();
        return com.nexora.platform.pagination.Page.of(items, cursors.encode(
                new com.nexora.platform.pagination.Cursor(last.createdAt().toString(), last.id(),
                        viewerId, endpoint, filter, clock.instant())));
    }

    /** Recent public posts. The signed-out discover surface. */
    @Transactional(readOnly = true)
    public List<PostView> publicRecent(NexoraPrincipal viewer, Instant before, int limit) {
        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());

        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_POST_LISTS,
                viewer == null || viewer.isAnonymous()
                        ? RateLimiter.accountKey("anonymous")
                        : RateLimiter.userKey(viewer.userId()));

        return project(viewer, posts.findPublicRecent(before, Limit.of(capped)));
    }

    // ------------------------------------------------------------------ profile tabs

    /**
     * An author's posts that carry photos, videos or GIFs, as this viewer may see them — the media tab.
     *
     * <p>Gated exactly like {@link #authorTimeline}: the profile gate first, so an invisible account has no
     * visible media either, then every post individually. Denied posts are dropped, not replaced, so a page can
     * be short; {@code nextCursor} is the only end signal.
     *
     * @throws NexoraException {@code USER_NOT_FOUND} when the profile is not visible, {@code INVALID_CURSOR}
     */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<PostView> authorMedia(NexoraPrincipal viewer, UUID authorId,
                                                                     String cursor, int limit) {
        PrivacyDecision profileGate = privacy.canViewProfile(viewer, authorId);
        if (profileGate.isDenied()) {
            profileGate.enforce();
        }
        consumeListBudget(viewer);

        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        UUID viewerId = viewerIdOf(viewer);
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash(authorId);
        Optional<com.nexora.platform.pagination.Cursor> after =
                cursors.decode(cursor, viewerId, MEDIA_TAB_ENDPOINT, filter);

        List<PostEntity> fetched = after.isEmpty()
                ? posts.findAuthorMediaFirstPage(authorId, Limit.of(capped + 1))
                : posts.findAuthorMediaAfter(authorId,
                        com.nexora.platform.pagination.CursorKeys.instant(after.get().sortKey()),
                        after.get().lastId(), Limit.of(capped + 1));
        return pageOf(viewer, fetched, capped, MEDIA_TAB_ENDPOINT, filter);
    }

    /**
     * Posts that mention an account, as this viewer may see them — the tagged tab.
     *
     * <h2>Three gates, all of them</h2>
     * <ol>
     *   <li><b>The mentioned account's profile.</b> An account invisible to this viewer — private, blocked in
     *       either direction, deactivated — has no visible tagged tab: {@code USER_NOT_FOUND}, the same answer the
     *       profile gives.</li>
     *   <li><b>Blocks between the mentioned account and each author.</b> A post by somebody the profile's owner
     *       has blocked, or who has blocked them, is not shown on their profile even to third parties who could
     *       read it elsewhere. The tab is a surface the owner is presented through, and a blocked harasser's
     *       mentions are the one thing it must never collect.</li>
     *   <li><b>Every post, per viewer.</b> The ordinary gate: audience, blocks with the viewer, the container,
     *       labels. A friends-only post mentioning somebody is visible here only to the author's friends.</li>
     * </ol>
     *
     * @throws NexoraException {@code USER_NOT_FOUND}, {@code INVALID_CURSOR}
     */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<PostView> tagged(NexoraPrincipal viewer, UUID userId,
                                                                String cursor, int limit) {
        PrivacyDecision profileGate = privacy.canViewProfile(viewer, userId);
        if (profileGate.isDenied()) {
            profileGate.enforce();
        }
        consumeListBudget(viewer);

        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        UUID viewerId = viewerIdOf(viewer);
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash(userId);
        Optional<com.nexora.platform.pagination.Cursor> after =
                cursors.decode(cursor, viewerId, TAGGED_TAB_ENDPOINT, filter);

        List<PostEntity> fetched = after.isEmpty()
                ? posts.findMentioningFirstPage(userId, Limit.of(capped + 1))
                : posts.findMentioningAfter(userId,
                        com.nexora.platform.pagination.CursorKeys.instant(after.get().sortKey()),
                        after.get().lastId(), Limit.of(capped + 1));

        // Gate 2, in one query for every author on the page. Applied to the fetched rows before the cursor is
        // taken from them, so a withheld post still advances the cursor and is never served on the next page.
        Set<UUID> authors = new LinkedHashSet<>();
        fetched.forEach(post -> authors.add(post.getAuthorId()));
        Set<UUID> blockedWithOwner = authors.isEmpty() ? Set.of() : socialGraph.blockedAmong(userId, authors);
        return pageOf(viewer, fetched, capped, TAGGED_TAB_ENDPOINT, filter,
                post -> !blockedWithOwner.contains(post.getAuthorId()));
    }

    // ------------------------------------------------------------------ hashtag timeline

    /**
     * Posts carrying a hashtag, newest first, as this viewer may see them.
     *
     * <h2>The same gate as every other list</h2>
     * Candidates are fetched by tag and then projected through {@link #project}, so each post passes the one
     * visibility evaluator with everything it needs batched for the page: audience and custom-audience membership,
     * blocks in either direction between the viewer and the author, the author's settings, safety labels (the
     * geo-aware fold is inside {@code labelsFor}) and the community container gate. Nothing about a tag makes a post
     * more visible than it is on its author's own timeline.
     *
     * <h2>Anonymous readers get PUBLIC rows only, in the query</h2>
     * Mirroring {@code /posts/public}: for an anonymous caller the candidate query itself selects
     * {@code audience = 'PUBLIC'}, and the gate then runs anyway. A signed-in caller's candidates span every audience
     * and the gate decides — a friends-only post tagged {@code #x} is on the tag's timeline for the author's friends
     * and nobody else.
     *
     * <p>A tag T&amp;S has blocked answers {@code 404}, the same as following it or searching for it does. Denied
     * rows are dropped rather than replaced and the cursor is taken from the last row <em>fetched</em>, so a short
     * page is normal and only a null {@code nextCursor} means the end.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code INVALID_HASHTAG}), {@code NOT_FOUND} for a blocked
     *         tag, {@code INVALID_CURSOR}, {@code RATE_LIMITED}
     */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<PostView> hashtagTimeline(NexoraPrincipal viewer, String rawTag,
                                                                         String cursor, int limit) {
        String tag = com.nexora.posts.api.HashtagFollows.normalise(rawTag);
        if (tag == null) {
            throw NexoraException.validation("tag", "INVALID_HASHTAG",
                    "That isn't a hashtag. Use letters, numbers and underscores.");
        }
        if (hashtags.isBlocked(tag)) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        consumeListBudget(viewer);

        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        UUID viewerId = viewerIdOf(viewer);
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash(tag);
        Optional<com.nexora.platform.pagination.Cursor> after =
                cursors.decode(cursor, viewerId, HASHTAG_TIMELINE_ENDPOINT, filter);

        java.util.Collection<String> audiences = candidateAudiences(viewer);
        List<PostEntity> fetched = after.isEmpty()
                ? posts.findTaggedWithFirstPage(tag, audiences, Limit.of(capped + 1))
                : posts.findTaggedWithAfter(tag, audiences,
                        com.nexora.platform.pagination.CursorKeys.instant(after.get().sortKey()),
                        after.get().lastId(), Limit.of(capped + 1));
        return pageOf(viewer, fetched, capped, HASHTAG_TIMELINE_ENDPOINT, filter);
    }

    /**
     * The audiences a hashtag-timeline candidate may have: {@code PUBLIC} alone for an anonymous reader, every
     * audience otherwise. Package-private so the anonymous restriction is pinned by a test rather than by review.
     */
    static java.util.Collection<String> candidateAudiences(NexoraPrincipal viewer) {
        if (viewer == null || viewer.isAnonymous()) {
            return List.of(Audience.PUBLIC.name());
        }
        return java.util.Arrays.stream(Audience.values()).map(Audience::name).toList();
    }

    // ------------------------------------------------------------------ scheduled posts

    /**
     * The caller's own scheduled posts, soonest first.
     *
     * <p>Readable with the ordinary post-read permission rather than the scheduling one, deliberately: an account
     * that has lost the creator role since scheduling must still be able to see what is queued under its name —
     * and delete it — rather than have it publish unseen.
     */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<PostView> scheduled(NexoraPrincipal author, String cursor,
                                                                   int limit) {
        consumeListBudget(author);
        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        String filter = SCHEDULED_ENDPOINT;
        Optional<com.nexora.platform.pagination.Cursor> after =
                cursors.decode(cursor, author.userId(), SCHEDULED_ENDPOINT, filter);
        List<PostEntity> fetched = after.isEmpty()
                ? posts.findAuthorScheduledFirstPage(author.userId(), Limit.of(capped + 1))
                : posts.findAuthorScheduledAfter(author.userId(),
                        com.nexora.platform.pagination.CursorKeys.instant(after.get().sortKey()),
                        after.get().lastId(), Limit.of(capped + 1));

        boolean more = fetched.size() > capped;
        List<PostEntity> page = more ? fetched.subList(0, capped) : fetched;
        String next = null;
        if (more) {
            PostEntity last = page.get(page.size() - 1);
            next = cursors.encode(new com.nexora.platform.pagination.Cursor(last.getScheduledFor().toString(),
                    last.getId(), author.userId(), SCHEDULED_ENDPOINT, filter, clock.instant()));
        }
        return com.nexora.platform.pagination.Page.of(project(author, page), next);
    }

    /**
     * Moves a scheduled post to a new time, under the same bounds as scheduling it.
     *
     * @throws NexoraException {@code POST_NOT_FOUND} when the post is not the caller's or is no longer
     *         scheduled — including because the publisher got there first, which is indistinguishable to the
     *         author from having published it themselves
     */
    @Transactional
    public PostView reschedule(NexoraPrincipal author, UUID postId, Instant publishAt) {
        PostEntity post = lockedScheduledOwnedBy(author, postId);
        requireScheduleWindow(publishAt);
        post.reschedule(publishAt);
        posts.save(post);
        log.info("Post {} rescheduled by {} for {}", postId, author.userId(), publishAt);
        return viewOf(author, post, entities.findByPostId(postId), null);
    }

    /**
     * Publishes a scheduled post immediately. Idempotent in effect: a post the publisher already released answers
     * {@code POST_NOT_FOUND} here — it is no longer scheduled — and is not published twice.
     */
    @Transactional
    public PostView publishNow(NexoraPrincipal author, UUID postId) {
        lockedScheduledOwnedBy(author, postId);
        if (restrictions.isRestricted(author.userId(),
                com.nexora.moderation.api.RestrictionCheck.Capability.POST)) {
            // The same refusal create gives, with the reason and the end time.
            restrictions.requireNotRestricted(author.userId(),
                    com.nexora.moderation.api.RestrictionCheck.Capability.POST);
        }
        // No media wait here: "publish now" is the author's explicit instruction, and a post published now shows
        // its processing slots like any other post published now. Waiting would turn the author's own request into
        // a refusal they cannot act on.
        if (!publishLocked(postId, clock.instant(), false)) {
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
        PostEntity published = posts.findLive(postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        return viewOf(author, published, entities.findByPostId(postId), null);
    }

    /** Cancels only a still-scheduled post, under the same row lock as publication. */
    @Transactional
    public void cancelScheduled(NexoraPrincipal author, UUID postId) {
        deleteAuthorized(author, lockedScheduledOwnedBy(author, postId));
    }

    /**
     * Claims and publishes one batch of due scheduled posts. Called by {@link ScheduledPostPublisher}, through
     * the proxy, so this is the transaction the {@code SKIP LOCKED} claim lives in.
     */
    @Transactional
    public PublishOutcome publishDueScheduled(int batchSize) {
        Instant now = clock.instant();
        List<UUID> due = posts.claimDueScheduled(now, batchSize);
        int published = 0;
        for (UUID postId : due) {
            if (publishLocked(postId, now, true)) {
                published++;
            }
        }
        return new PublishOutcome(due.size(), published);
    }

    /**
     * Ids of due scheduled posts, without locking them. The publisher's isolation path after a batch failed: each
     * id is then published in its own transaction by {@link #publishDueOne}, so one post that cannot be published
     * no longer rolls back — and so blocks — every post claimed alongside it.
     */
    @Transactional(readOnly = true)
    public List<UUID> dueScheduledIds(int limit) {
        return posts.findDueScheduledIds(clock.instant(), Math.min(Math.max(limit, 1), 500));
    }

    /**
     * Claims and publishes one due scheduled post in its own transaction. {@code SKIP LOCKED}, so a post another
     * publisher holds is skipped rather than waited for.
     *
     * @return true when this call published it
     */
    @Transactional
    public boolean publishDueOne(UUID postId) {
        Instant now = clock.instant();
        if (posts.claimDueScheduledOne(postId, now).isEmpty()) {
            return false;
        }
        return publishLocked(postId, now, true);
    }

    /**
     * Moves a post that failed to publish out of the head of the queue, by the restriction retry interval, so the
     * publisher's next pass reaches every post behind it. The failure itself is logged by the caller.
     */
    @Transactional
    public void deferAfterFailure(UUID postId) {
        Instant now = clock.instant();
        // The failed publication transaction has already released its lock. An author may
        // have moved the post into the future, or another publisher may already have deferred it.
        posts.deferDueScheduledAfterFailure(postId, now, now.plus(scheduling.restrictionRetry()));
    }

    /** @param claimed rows locked this pass; fewer than the batch means the queue is drained */
    public record PublishOutcome(int claimed, int published) {
    }

    /**
     * The publication itself, on a row the caller has already locked.
     *
     * <p>Order matters. The restriction check comes first, so an account restricted since scheduling does not
     * publish through the scheduler what it could not publish by hand — the post waits
     * {@link PostSchedulingProperties#restrictionRetry} and is looked at again, which also keeps a restricted
     * account's queue from blocking everybody else's at the head of the claim order. Then the guarded flip, whose
     * row count is what makes this idempotent. Only a flip that happened raises the event.
     *
     * @return true when this call published the post
     */
    private boolean publishLocked(UUID postId, Instant now, boolean waitForMedia) {
        Optional<PostEntity> found = posts.findLive(postId).filter(PostEntity::isScheduled);
        if (found.isEmpty()) {
            return false;
        }
        PostEntity post = found.get();
        UUID authorId = post.getAuthorId();
        Audience audience = post.getAudience();

        if (restrictions.isRestricted(authorId, com.nexora.moderation.api.RestrictionCheck.Capability.POST)) {
            posts.deferScheduled(postId, now.plus(scheduling.restrictionRetry()));
            log.info("Scheduled post {} deferred: author {} is restricted from posting", postId, authorId);
            return false;
        }
        // The account itself, not only moderation's capability restrictions: a deactivated, suspended, banned or
        // deletion-pending account cannot post by hand, so its queue does not publish either. Deferred rather than
        // dropped, so a reactivated account's queue resumes; erasure deletes the rows outright.
        boolean authorCanWrite = accounts.findById(authorId)
                .map(account -> account.state() != null && account.state().canWrite())
                .orElse(false);
        if (!authorCanWrite) {
            posts.deferScheduled(postId, now.plus(scheduling.restrictionRetry()));
            log.info("Scheduled post {} deferred: author {} cannot currently post", postId, authorId);
            return false;
        }

        // Media must be ready before a scheduled post goes live. Unlike a post published now — which shows its
        // author a "processing" slot for a few seconds — a scheduled post is published to followers at a moment
        // nobody is watching, and going live with a spinner in place of the video is the one thing scheduling
        // it was meant to avoid. So a post whose media is still processing waits, re-checked every
        // MEDIA_WAIT_RETRY, bounded by MEDIA_WAIT_MAX; after that it publishes as a post published now would, with
        // whatever slots are ready. Media that failed or was rejected does not hold it up — no amount of waiting
        // fixes that, and the post renders without the missing slot.
        if (waitForMedia && awaitingMedia(post, now)) {
            posts.deferScheduled(postId, now.plus(MEDIA_WAIT_RETRY));
            log.info("Scheduled post {} deferred: media still processing", postId);
            return false;
        }

        List<UUID> notifiable = entities.findByPostIdIn(List.of(postId)).stream()
                .filter(span -> span.getKind() == PostEntityRef.Kind.MENTION && span.isResolved())
                .map(PostEntityRef::getTargetUserId)
                .filter(java.util.Objects::nonNull)
                .filter(target -> !target.equals(authorId))
                .distinct()
                .toList();

        Instant publishedAt = persistedTransitionTime(now);
        if (posts.publishScheduled(postId, publishedAt) == 0) {
            return false;
        }
        hashtags.registerUsage(postId, now);
        // Community and page posts cannot be scheduled (requireSchedulable), so both ids are null here and there
        // is no container counter to move.
        events.publish(new PostCreated(
                Uuid7.generate(), postId, authorId, audience, notifiable, null, null, publishedAt, now));
        log.info("Scheduled post {} by {} published", postId, authorId);
        return true;
    }

    /** How often a due scheduled post re-checks media that is still processing. */
    private static final Duration MEDIA_WAIT_RETRY = Duration.ofMinutes(1);
    /** How long a scheduled post may wait for processing media, beyond the longest lead it could have had. */
    private static final Duration MEDIA_WAIT_MAX = Duration.ofHours(2);

    private boolean awaitingMedia(PostEntity post, Instant now) {
        if (post.getKind() == PostEntity.Kind.TEXT || post.getKind() == PostEntity.Kind.POLL) {
            return false;
        }
        // The moment the post first fell due is not recorded, so the wait is bounded from creation: at most
        // MEDIA_WAIT_MAX past the latest time it could ever have been scheduled for. Generous, never unbounded.
        Instant createdAt = post.getCreatedAt();
        if (createdAt != null && now.isAfter(createdAt.plus(scheduling.maxLead()).plus(MEDIA_WAIT_MAX))) {
            return false;
        }
        List<UUID> assetIds = postMedia.findByPostIdIn(List.of(post.getId())).stream()
                .map(PostMediaEntity::getMediaAssetId)
                .toList();
        if (assetIds.isEmpty()) {
            return false;
        }
        return mediaAccess.statusesOf(assetIds).values().stream()
                .anyMatch(status -> "PENDING".equals(status) || "UPLOADED".equals(status)
                        || "PROCESSING".equals(status));
    }

    private PostEntity lockedScheduledOwnedBy(NexoraPrincipal author, UUID postId) {
        if (posts.lockScheduled(postId).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
        PostEntity post = posts.findLive(postId)
                .filter(PostEntity::isScheduled)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        requireAuthor(author, post);
        return post;
    }

    /**
     * Whether this post may be scheduled at all, and for this time.
     *
     * <h2>What cannot be scheduled, and why</h2>
     * <ul>
     *   <li><b>Page posts.</b> A page's operators change, and a post queued by somebody who has since lost their
     *       role would publish under the brand's name with nobody left who chose to. Deciding who may still
     *       release it is a page-permissions feature, not a scheduler feature.</li>
     *   <li><b>Community posts.</b> Membership, bans and the approval setting can all change between scheduling
     *       and publication, and the approval queue has no notion of "held until". Rather than re-derive every
     *       community rule at publish time and publish into a community the author may have been banned from,
     *       community posts are published now or not at all.</li>
     *   <li><b>Polls.</b> A poll's closing time is fixed when it is attached; a scheduled poll would open already
     *       part-way through its voting window.</li>
     * </ul>
     *
     * <p>The permission is {@code posts:schedule:write:own}, held by {@code CREATOR} and {@code BUSINESS} —
     * {@code RBAC_MATRIX.md} §4.3 and the reasoning on the constant.
     */
    private void requireSchedulable(NexoraPrincipal author, CreatePostCommand command, Instant publishAt) {
        if (!author.hasPermission(com.nexora.platform.security.Permission.POSTS_SCHEDULE_WRITE_OWN)) {
            throw new NexoraException(ErrorCode.FORBIDDEN, "Scheduling posts is available to creator accounts.");
        }
        if (command.authorPageId() != null) {
            throw NexoraException.validation("scheduledFor", "NOT_SCHEDULABLE",
                    "Posts from a page can't be scheduled yet.");
        }
        if (command.communityId() != null) {
            throw NexoraException.validation("scheduledFor", "NOT_SCHEDULABLE",
                    "Posts in a community can't be scheduled.");
        }
        if (command.poll() != null) {
            throw NexoraException.validation("scheduledFor", "NOT_SCHEDULABLE",
                    "A poll can't be scheduled — it would open part-way through its voting time.");
        }
        requireScheduleWindow(publishAt);
        if (posts.countAuthorScheduled(author.userId()) >= scheduling.maxPerAccount()) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "You have the most scheduled posts you can. Publish or delete one first.");
        }
    }

    private void requireScheduleWindow(Instant publishAt) {
        Instant now = clock.instant();
        if (publishAt == null) {
            throw NexoraException.validation("scheduledFor", "REQUIRED", "Choose when to publish.");
        }
        if (publishAt.isBefore(now.plus(scheduling.minLead()))) {
            throw NexoraException.validation("scheduledFor", "TOO_SOON",
                    "Schedule at least %d minutes ahead, or post now.".formatted(scheduling.minLead().toMinutes()));
        }
        if (publishAt.isAfter(now.plus(scheduling.maxLead()))) {
            throw NexoraException.validation("scheduledFor", "TOO_FAR",
                    "Posts can be scheduled up to %d days ahead.".formatted(scheduling.maxLead().toDays()));
        }
    }

    /** Validates a feeling key against the catalogue. Null stays null. */
    private static String feelingOrThrow(String raw) {
        if (raw == null) {
            return null;
        }
        return com.nexora.posts.api.Feeling.parse(raw)
                .map(Enum::name)
                .orElseThrow(() -> NexoraException.validation("feeling", "UNKNOWN_FEELING",
                        "Choose a feeling from the list."));
    }

    /** Field-shaped validation for a location, before anything is written. */
    private static void validateLocation(LocationInput location) {
        if (location == null) {
            return;
        }
        String name = location.name() == null ? null : location.name().strip();
        boolean hasName = name != null && !name.isEmpty();
        if (hasName && name.codePointCount(0, name.length()) > PostEntity.LOCATION_NAME_MAX) {
            throw NexoraException.validation("location.name", "TOO_LONG",
                    "Place names can be up to %d characters.".formatted(PostEntity.LOCATION_NAME_MAX));
        }
        if ((location.lat() == null) != (location.lon() == null)) {
            throw NexoraException.validation("location", "INCOMPLETE_COORDINATES",
                    "Send both latitude and longitude, or neither.");
        }
        if (location.lat() != null
                && (!Double.isFinite(location.lat()) || location.lat() < -90 || location.lat() > 90)) {
            throw NexoraException.validation("location.lat", "OUT_OF_RANGE", "Latitude is between -90 and 90.");
        }
        if (location.lon() != null
                && (!Double.isFinite(location.lon()) || location.lon() < -180 || location.lon() > 180)) {
            throw NexoraException.validation("location.lon", "OUT_OF_RANGE", "Longitude is between -180 and 180.");
        }
        if (!hasName && location.lat() == null) {
            throw NexoraException.validation("location", "REQUIRED", "A location needs a name or coordinates.");
        }
    }

    private static void applyLocation(PostEntity post, LocationInput location) {
        if (location != null) {
            post.setLocation(location.name(), location.lat(), location.lon());
        }
    }

    private void consumeListBudget(NexoraPrincipal viewer) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_POST_LISTS,
                viewer == null || viewer.isAnonymous()
                        ? RateLimiter.accountKey("anonymous")
                        : RateLimiter.userKey(viewer.userId()));
    }

    private static UUID viewerIdOf(NexoraPrincipal viewer) {
        return viewer == null || viewer.isAnonymous() ? null : viewer.userId();
    }

    private com.nexora.platform.pagination.Page<PostView> pageOf(NexoraPrincipal viewer, List<PostEntity> fetched,
                                                                 int capped, String endpoint, String filter) {
        return pageOf(viewer, fetched, capped, endpoint, filter, post -> true);
    }

    /**
     * A keyset page over {@code (createdAt, id)} newest first, with the cursor taken from the last row
     * <em>fetched</em> rather than the last row shown — so rows the gate withholds still advance it.
     */
    private com.nexora.platform.pagination.Page<PostView> pageOf(NexoraPrincipal viewer, List<PostEntity> fetched,
                                                                 int capped, String endpoint, String filter,
                                                                 java.util.function.Predicate<PostEntity> keep) {
        boolean more = fetched.size() > capped;
        List<PostEntity> page = more ? fetched.subList(0, capped) : fetched;
        String next = null;
        if (more) {
            PostEntity last = page.get(page.size() - 1);
            next = cursors.encode(new com.nexora.platform.pagination.Cursor(last.getCreatedAt().toString(),
                    last.getId(), viewerIdOf(viewer), endpoint, filter, clock.instant()));
        }
        List<PostEntity> kept = page.stream().filter(keep).toList();
        return com.nexora.platform.pagination.Page.of(project(viewer, kept), next);
    }

    private static final String MEDIA_TAB_ENDPOINT = "posts.author.media";
    private static final String TAGGED_TAB_ENDPOINT = "posts.tagged";
    private static final String SCHEDULED_ENDPOINT = "posts.scheduled";
    private static final String HASHTAG_TIMELINE_ENDPOINT = "posts.hashtag.timeline";

    /** Media kinds a post may carry. Audio and documents are message attachments only. */
    private static final Set<String> VISUAL_ASSET_KINDS = Set.of("IMAGE", "VIDEO", "GIF");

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
     * Edits the body, within the configured window. The original single-field form, kept for callers that
     * predate location and feeling.
     */
    @Transactional
    public PostView edit(NexoraPrincipal author, UUID postId, String newBody) {
        return edit(author, postId, new EditPostCommand(newBody, null, false, null, false));
    }

    /**
     * Edits a post's body, location and/or feeling, within the configured window.
     *
     * <p>The window exists because an unlimited edit turns a widely-shared post into a bait-and-switch: a
     * benign post collects reach, then becomes something else. 24 hours is long enough to fix a typo and
     * short enough that the reach a post has already earned still belongs to what it said.
     *
     * <p>A location or feeling change is an edit like a body change and marks the post edited: "I'm at the
     * stadium" is part of what a post says, and moving it after the reach is earned is the same bait-and-switch.
     * A post that is still scheduled has no readers yet, so it may be edited at any time before it publishes and
     * is not marked edited — see {@link PostEntity#markEdited}.
     *
     * @throws NexoraException {@code POST_NOT_FOUND} for somebody else's post, {@code GONE} past the window,
     *         {@code VALIDATION_FAILED} for an empty edit or a bad value
     */
    @Transactional
    public PostView edit(NexoraPrincipal author, UUID postId, EditPostCommand command) {
        PostEntity post = lockedOwnedLive(author, postId);

        return editResolved(author, post, command);
    }

    /**
     * Updates a caption only while the post is still scheduled and matches the editor's snapshot.
     * Uses the same row lock as publication, rescheduling and cancellation; the legacy edit route
     * intentionally continues to support already published posts within its edit window.
     */
    @Transactional
    public PostView editScheduledCaption(NexoraPrincipal author, UUID postId, String body,
                                         String expectedBody, Instant expectedScheduledFor) {
        PostEntity post = lockedScheduledOwnedBy(author, postId);
        if (body == null || expectedBody == null || expectedScheduledFor == null) {
            throw NexoraException.validation("body", "REQUIRED", "Reload the scheduled post before editing.");
        }
        String existing = post.getBody() == null ? "" : post.getBody();
        if (!existing.equals(expectedBody) || !expectedScheduledFor.equals(post.getScheduledFor())) {
            throw new NexoraException(ErrorCode.CONFLICT, "This scheduled post changed. Reload before editing.");
        }
        return editResolved(author, post, new EditPostCommand(body, null, false, null, false));
    }

    private PostView editResolved(NexoraPrincipal author, PostEntity post, EditPostCommand command) {
        UUID postId = post.getId();
        Instant operationTime = clock.instant();
        if (!post.isScheduled() && !post.withinEditWindow(operationTime, limits().postEditWindow())) {
            throw new NexoraException(ErrorCode.GONE,
                    "This post can no longer be edited.");
        }
        Instant now = post.isScheduled() ? operationTime : persistedTransitionTime(operationTime);

        boolean bodyChange = command.body() != null;
        boolean locationChange = command.location() != null || command.clearLocation();
        boolean feelingChange = command.feeling() != null || command.clearFeeling();
        if (!bodyChange && !locationChange && !feelingChange) {
            throw NexoraException.validation("body", "REQUIRED", "Change something first.");
        }
        if (command.location() != null && command.clearLocation()) {
            throw NexoraException.validation("location", "CONFLICT",
                    "Either set a location or remove it, not both.");
        }
        if (command.feeling() != null && command.clearFeeling()) {
            throw NexoraException.validation("feeling", "CONFLICT",
                    "Either set a feeling or remove it, not both.");
        }

        String body = post.getBody();
        if (bodyChange) {
            body = normaliseBody(command.body());
            if (body == null || body.isBlank()) {
                throw NexoraException.validation("body", "REQUIRED", "A post can't be empty.");
            }
            if (com.nexora.platform.text.LinearScanner.codePointLength(body) > limits().postBodyMaxChars()) {
                throw NexoraException.validation("body", "TOO_LONG",
                        "Posts can be up to %d characters.".formatted(limits().postBodyMaxChars()));
            }
            post.setLinkSuspicious(linkGuard.check(body, "post", author.userId()).suspicious());
        }
        String feeling = feelingChange && !command.clearFeeling() ? feelingOrThrow(command.feeling()) : null;
        validateLocation(command.location());

        if (bodyChange) {
            // The hash follows the text. Keeping the old one let an edit launder a duplicate past the signal.
            post.edit(body, com.nexora.platform.text.SimHash.of(body), now);
        } else {
            post.markEdited(now);
        }
        if (command.clearLocation()) {
            post.clearLocation();
        } else if (command.location() != null) {
            applyLocation(post, command.location());
        }
        if (feelingChange) {
            post.setFeeling(feeling);
        }
        posts.save(post);

        List<PostEntityRef> spans;
        if (bodyChange) {
            // Offsets move with the text, so the spans are rebuilt rather than diffed.
            entities.deleteByPostId(postId);
            PostEntityExtractor.Extraction extraction = extractor.extract(postId, body, author);
            if (!extraction.spans().isEmpty()) {
                entities.saveAll(extraction.spans());
            }
            spans = extraction.spans();
            // The card follows the text: a preview of a link the post no longer contains would be showing readers
            // something the author removed. Taken from the new spans rather than re-read, since they are not
            // flushed yet. Only a published post is re-queued; a scheduled or held one is queued by the PostCreated
            // its publication raises, so its link is not fetched before anybody can read the post.
            String firstLink = post.getState() != PostEntity.State.PUBLISHED ? null : spans.stream()
                    .filter(span -> span.getKind() == PostEntityRef.Kind.LINK && span.getUrl() != null)
                    .min(java.util.Comparator.comparingInt(PostEntityRef::getOffsetStart))
                    .map(PostEntityRef::getUrl)
                    .orElse(null);
            linkPreviewQueue.replace(postId, firstLink);
        } else {
            spans = entities.findByPostId(postId);
        }

        // Same transaction as the edit, through the outbox. Flags only, never the text.
        events.publish(new com.nexora.posts.api.PostEvents.PostUpdated(
                Uuid7.generate(), postId, post.getAuthorId(), bodyChange, locationChange, feelingChange,
                post.getState() == PostEntity.State.PUBLISHED, now, now));

        log.info("Post {} edited by {} (body={}, location={}, feeling={})",
                postId, author.userId(), bodyChange, locationChange, feelingChange);
        return viewOf(author, post, spans, null);
    }

    /**
     * @param body          the new text, or null to leave it unchanged
     * @param location      a new location, or null to leave it unchanged
     * @param clearLocation removes the location; mutually exclusive with {@code location}
     * @param feeling       a key from {@link com.nexora.posts.api.Feeling}, or null to leave it unchanged
     * @param clearFeeling  removes the feeling; mutually exclusive with {@code feeling}
     */
    public record EditPostCommand(String body, LocationInput location, boolean clearLocation,
                                  String feeling, boolean clearFeeling) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "EditPostCommand[bodyLength=%d, location=%s, clearLocation=%s, feeling=%s, clearFeeling=%s]"
                    .formatted(body == null ? 0 : body.length(), location != null, clearLocation, feeling,
                            clearFeeling);
        }
    }

    /**
     * A location as the composer sends it. Coordinates are rounded to three decimals by {@link PostEntity}, never
     * stored as sent.
     */
    public record LocationInput(String name, Double lat, Double lon) {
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
        PostEntity post = lockedOwnedLive(author, postId);
        return changeLockedAudience(author, post, audience, customUserIds);
    }

    /** Conditional ordinary personal published post audience edit, narrower than the legacy route. */
    @Transactional
    public PostView changeStandaloneAudience(NexoraPrincipal author, UUID postId,
                                              Audience expectedAudience, Audience audience) {
        if (expectedAudience == null || !expectedAudience.isComparable()
                || audience == null || !audience.isComparable()) {
            throw NexoraException.validation("audience", "NOT_PERMITTED",
                    "Choose an ordinary post audience.");
        }
        PostEntity post = lockedOwnedLive(author, postId);
        if (!canChangeStandaloneAudience(author, post)) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "This post is not eligible for a standalone audience change.");
        }
        if (post.getAudience() != expectedAudience) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        return changeLockedAudience(author, post, audience, List.of());
    }

    private static boolean canChangeStandaloneAudience(NexoraPrincipal viewer, PostEntity post) {
        if (viewer == null || viewer.isAnonymous() || !viewer.userId().equals(post.getAuthorId())
                || !viewer.accountState().canWrite() || !viewer.hasPermission(Permission.POSTS_POST_AUDIENCE_WRITE_OWN)
                || post.isDeleted() || !post.isPublished() || post.isArchived() || post.isRemovedByCommunity()
                || post.getAuthorPageId() != null || post.isInCommunity() || post.isInEvent()
                || post.getOriginalPostId() != null || post.getScheduledFor() != null
                || !post.getAudience().isComparable()) {
            return false;
        }
        return switch (post.getKind()) {
            case TEXT, IMAGE, GALLERY, VIDEO, GIF, POLL, LINK -> true;
            default -> false;
        };
    }

    private PostView changeLockedAudience(NexoraPrincipal author, PostEntity post, Audience audience,
                                          List<UUID> customUserIds) {
        UUID postId = post.getId();
        PrivacyLevel ceiling = privacy.settingsOf(author.userId())
                .level(PrivacySetting.POST_VISIBILITY_CEILING);
        Audience effective = evaluator.effectiveAudience(audience, ceiling);
        Audience previous = post.getAudience();

        post.changeAudience(effective);
        posts.save(post);

        if (effective == Audience.CUSTOM) {
            persistCustomAudience(postId, author, customUserIds);
        }

        // Only a real change, or a CUSTOM list edit (membership changed even though the level did not). The
        // effective audience, after the ceiling, is what consumers must act on.
        if (previous != effective || effective == Audience.CUSTOM) {
            events.publish(new com.nexora.posts.api.PostEvents.PostAudienceChanged(
                    Uuid7.generate(), postId, post.getAuthorId(), previous, effective, clock.instant()));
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
        PostEntity post = posts.findOwnedLiveForUpdate(postId, author.userId())
                .orElseGet(() -> {
                    UUID pageId = posts.findLivePageId(postId)
                            .filter(page -> pages.rolesOf(author.userId()).get(page)
                                    == com.nexora.pages.api.PageRole.ADMIN)
                            .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
                    // Only load/lock the authorized page row. Recheck membership after waiting for the lock.
                    return posts.findPageLiveForUpdate(postId, pageId)
                            .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
                });
        requireAuthorOrPageAdmin(author, post);
        deleteAuthorized(author, post);
    }

    private void deleteAuthorized(NexoraPrincipal author, PostEntity post) {
        UUID postId = post.getId();
        Instant deletedAt = clock.instant();
        post.softDelete(deletedAt);
        posts.save(post);

        // The current live owned repost is already row-locked. Generic owner deletion
        // retires the same contribution as unshare; no second owner/original advisory lock
        // here (unshare takes that lock before acquiring this row).
        if (post.getKind() == PostEntity.Kind.REPOST && post.getOriginalPostId() != null) {
            posts.adjustShareCount(post.getOriginalPostId(), -1);
        }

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

    // ------------------------------------------------------------------ archive

    private static final String ARCHIVED_ENDPOINT = "posts.archived";

    /**
     * Archives one of the caller's own posts: hidden from everybody else, not deleted (brief §10).
     *
     * <p>Author only, and 404 for anybody else's post, for the reason {@link #requireAuthor} gives. Published posts
     * only — a scheduled or held post is already visible to nobody but its author, and archiving it would give it a
     * second, conflicting "hidden" state to reconcile when it publishes. Idempotent: archiving an archived post
     * returns it unchanged and publishes nothing, so a retried request does not purge twice.
     *
     * <p>Enforcement is not here. {@link PostVisibility} withholds an archived post from every non-author through
     * the container stage and the listing queries exclude it; this method only records the fact and tells the
     * derived surfaces (timelines, search) to drop it.
     */
    @Transactional
    public PostView archive(NexoraPrincipal author, UUID postId) {
        PostEntity post = lockedOwnedLive(author, postId);
        if (!post.isPublished()) {
            throw new NexoraException(ErrorCode.CONFLICT, "Only a published post can be archived.");
        }
        // An archive releases its pin slot. This also cleans a legacy hidden association on an
        // idempotent archive; no other post's pin is touched.
        retireCommunityPin(post);
        Instant now = persistedTransitionTime(clock.instant());
        if (post.archive(now)) {
            posts.save(post);
            events.publish(new com.nexora.posts.api.PostEvents.PostArchived(
                    Uuid7.generate(), postId, post.getAuthorId(), now));
            log.info("Post {} archived by {}", postId, author.userId());
        }
        return viewOf(author, post, entities.findByPostId(postId), null);
    }

    /** Restores an archived post to its audience. Idempotent in the same way as {@link #archive}. */
    @Transactional
    public PostView unarchive(NexoraPrincipal author, UUID postId) {
        PostEntity post = lockedOwnedLive(author, postId);
        if (post.isRemovedByCommunity()) {
            // Its community's moderators took it out (V1078); that is not the author's archive to undo. A 409 with the
            // reason rather than a silent no-op, so a client that offered the button learns why nothing happened.
            throw new NexoraException(ErrorCode.CONFLICT,
                    "This post was removed by community moderators and can't be restored.");
        }
        if (post.unarchive()) {
            // Historical archived rows could retain a hidden pin. Restoring content must not revive
            // it and exceed the live cap. Only retire on the actual transition: a repeated restore
            // must preserve a moderator's new explicit pin.
            retireCommunityPin(post);
            posts.save(post);
            events.publish(new com.nexora.posts.api.PostEvents.PostUnarchived(
                    Uuid7.generate(), postId, post.getAuthorId(), clock.instant()));
            log.info("Post {} unarchived by {}", postId, author.userId());
        }
        return viewOf(author, post, entities.findByPostId(postId), null);
    }

    /**
     * PostgreSQL stores post transition timestamps at microsecond precision, rounding the
     * JDBC nanosecond value to nearest (including a carry across a second). Canonicalize
     * these server-assigned values before assembling the receipt and transition event,
     * without changing policy clocks or a user-supplied schedule.
     */
    private static Instant persistedTransitionTime(Instant time) {
        return time.plusNanos(500).truncatedTo(java.time.temporal.ChronoUnit.MICROS);
    }

    private void retireCommunityPin(PostEntity post) {
        if (post.getCommunityId() != null) {
            posts.retireCommunityPin(post.getCommunityId(), post.getId());
        }
    }

    /**
     * The caller's own archive, most recently archived first. Keyset on {@code (archived_at, id)}; the cursor is
     * bound to the caller, so it cannot be replayed to page somebody else's archive.
     */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<PostView> archived(NexoraPrincipal author, String cursor,
                                                                  int limit) {
        consumeListBudget(author);
        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        String filter = ARCHIVED_ENDPOINT;
        Optional<com.nexora.platform.pagination.Cursor> after =
                cursors.decode(cursor, author.userId(), ARCHIVED_ENDPOINT, filter);
        List<PostEntity> fetched = after.isEmpty()
                ? posts.findAuthorArchivedFirstPage(author.userId(), Limit.of(capped + 1))
                : posts.findAuthorArchivedAfter(author.userId(),
                        com.nexora.platform.pagination.CursorKeys.instant(after.get().sortKey()),
                        after.get().lastId(), Limit.of(capped + 1));

        boolean more = fetched.size() > capped;
        List<PostEntity> page = more ? fetched.subList(0, capped) : fetched;
        String next = null;
        if (more) {
            PostEntity last = page.get(page.size() - 1);
            next = cursors.encode(new com.nexora.platform.pagination.Cursor(last.getArchivedAt().toString(),
                    last.getId(), author.userId(), ARCHIVED_ENDPOINT, filter, clock.instant()));
        }
        return com.nexora.platform.pagination.Page.of(project(author, page), next);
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
        return project(viewer, page, false);
    }

    /**
     * Projects a page, optionally as a container moderator reviewing submissions.
     *
     * @param reviewingAsModerator when true, every row's container gate is raised to
     *                             {@link com.nexora.privacy.api.CommunityGate#MODERATES}, which suppresses the
     *                             audience and ceiling stages. Passed by exactly one caller —
     *                             {@link #communityApprovalQueue}, which has already established through
     *                             {@code requireCommunityModerator} that this viewer moderates the one community
     *                             the page is drawn from. It is a parameter rather than something re-derived per
     *                             row because the authorization was decided before the query ran, and asking the
     *                             gate to rediscover it would be a second, weaker copy of the same rule.
     *                             <b>Never</b> true for a timeline read: a moderator browsing a community sees
     *                             exactly what its members see.
     */
    private List<PostView> project(NexoraPrincipal viewer, List<PostEntity> page,
                                   boolean reviewingAsModerator) {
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

        // Container gates for the whole page, batched by community rather than by post. Same reasoning as the
        // labels above and the same failure mode if it is forgotten: a community post would stay visible in
        // every feed while 404ing on its own page. This is the second of the three places a post's visibility
        // is decided, and it is the one that serves the feed — the label stage was inert here once for exactly
        // this reason, so the community stage is wired at the same time as the single-post path rather than
        // afterwards.
        // containerGatesFor rather than communityGatesFor: it adds the event stage (V1062), which needs the
        // principal. An event discussion post would otherwise fail closed here and vanish from its own thread.
        Map<UUID, com.nexora.privacy.api.CommunityGate> containers =
                visibility.containerGatesFor(page, viewer);

        if (reviewingAsModerator) {
            /*
             * Raised for every row, which is safe because of what the caller has already established: the page
             * comes from `findCommunityPending(communityId, ...)`, so every row is PENDING_APPROVAL in the one
             * community `requireCommunityModerator` has just confirmed this viewer moderates. There is no row
             * here from anywhere else for the raise to over-reach onto.
             *
             * Overwriting rather than merging on purpose. `communityGatesFor` returns READABLE for a moderator,
             * and READABLE is precisely the value that leaves the audience stage in charge — which is the bug
             * this replaces. A merge that preserved it would be a no-op.
             */
            containers.replaceAll((postId, gate) -> com.nexora.privacy.api.CommunityGate.MODERATES);
        }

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
                    // Defaulted to WITHHELD rather than NOT_APPLICABLE when absent. The map is built from this
                    // same page so a miss is impossible today; defaulting to "not in a container" would make a
                    // future bug that drops an entry into a silent world-readable leak, which is the wrong
                    // direction to fail in.
                    containers.getOrDefault(post.getId(),
                            com.nexora.privacy.api.CommunityGate.WITHHELD),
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
        Set<UUID> resharesOfBlocked = resharesOfBlockedAuthors(viewerId, allowed);

        // Page bylines for the whole page in one query, and only when a page post is actually present — a feed of
        // ordinary posts must not pay for a feature it is not using. Resolved after the gate like the media, for
        // the weaker version of the same reason: a byline is not a capability, but resolving one for a post the
        // viewer cannot see is work with no reader.
        List<UUID> bylinePageIds = allowed.stream()
                .map(PostEntity::getAuthorPageId)
                .filter(java.util.Objects::nonNull)
                .distinct()
                .toList();
        Map<UUID, PostView.AuthorPage> bylines = bylinePageIds.isEmpty()
                ? Map.of()
                : pages.summaries(bylinePageIds).values().stream()
                        .collect(java.util.stream.Collectors.toMap(
                                com.nexora.pages.api.PageAccess.Summary::pageId,
                                PostService::authorPageOf));

        // Link cards for the whole page in one query, after the gate for the same reason as the media: nothing is
        // resolved for a post this viewer will not be shown.
        Map<UUID, PostView.LinkPreview> previews = linkPreviewsFor(allowed);

        List<PostView> visible = new ArrayList<>(allowed.size());
        for (PostEntity post : allowed) {
            if (resharesOfBlocked.contains(post.getId())) {
                continue;
            }
            visible.add(viewOf(viewer, post,
                    spansByPost.getOrDefault(post.getId(), List.of()),
                    authors.get(post.getAuthorId()),
                    ownReactions.get(post.getId()),
                    saved.contains(post.getId()),
                    mediaByPost.getOrDefault(post.getId(), List.of()),
                    pollsByPost.get(post.getId()),
                    sharedByPost.get(post.getId()),
                    // A miss means the page is deleted or unpublished, and null is then the correct byline: the
                    // post renders with no author rather than falling back to the operator, because a page coming
                    // down must not retroactively out the person who posted for it.
                    post.getAuthorPageId() == null ? null : bylines.get(post.getAuthorPageId()),
                    previews.get(post.getId())));
        }
        return List.copyOf(visible);
    }

    /**
     * Settled link previews for already-gated posts, keyed by post id; one query.
     *
     * <p>A post flagged {@code link_suspicious} gets no card even if one was stored before the domain's reputation
     * changed: the flag is the demotion signal, and a rich card is promotion.
     */
    private Map<UUID, PostView.LinkPreview> linkPreviewsFor(List<PostEntity> gatedPosts) {
        List<UUID> ids = gatedPosts.stream()
                .filter(post -> !post.isLinkSuspicious())
                .map(PostEntity::getId)
                .toList();
        if (ids.isEmpty()) {
            return Map.of();
        }
        Map<UUID, PostView.LinkPreview> byPost = new HashMap<>();
        linkPreviews.previewsFor(ids).forEach((postId, preview) -> byPost.put(postId, new PostView.LinkPreview(
                preview.url(), preview.title(), preview.description(), preview.imageUrl(), preview.siteName())));
        return byPost;
    }

    /**
     * A community moderator in a block with a pending post's author may not decide it (PRIVACY_MODEL.md §4.1,
     * communities row: the blocked party's moderation actions on the other's content are blocked).
     *
     * <p>The approval queue already hides the post from them — the evaluator's block stage runs before the
     * container stage that {@code MODERATES} raises — so the post is decided by another moderator, which is the
     * re-routing the privacy model asks for. This closes the by-id path, with the same {@code POST_NOT_FOUND} a
     * missing post gives, so the refusal does not reveal the block.
     *
     * <p>A community whose every moderator is in a block with the author leaves the post pending; there is no
     * platform-queue fallback ({@link CommunityModerationRouter} says why). The refusal records that case for
     * operators, and the author is told when the blocks are their own ({@code PostView.pendingReviewUnavailable}).
     */
    private void requireNotBlockedWithAuthor(NexoraPrincipal moderator, PostEntity post) {
        if (socialGraph.blockedEitherWay(moderator.userId(), post.getAuthorId())) {
            CommunityModerationRouter.Route route = communityReviewRoute(post);
            if (route.stuck()) {
                log.info("Held post {} in community {} has no moderator outside a block with its author ({})",
                        post.getId(), post.getCommunityId(), route);
            }
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
    }

    /**
     * Third-party pure reposts, on this page, of an author blocked either way with the viewer.
     *
     * <p>{@code PRIVACY_MODEL.md} §4.1 (feed row): "Reshares <em>of</em> B's content by third parties are also
     * removed". The embed alone is already safe — {@link #sharedPostsFor} gates the original and returns
     * {@code unavailable}, carrying only the id — but a pure repost has no content of its own, so what remained was
     * a "T reposted" card around nothing, which both clutters the page and tells the viewer that T shared something
     * they are not allowed to see. The repost is dropped from list surfaces instead.
     *
     * <p>Only pure reposts: a quote is the quoter's own words and stays, with the unavailable embed. Not the
     * viewer's own reposts either, so they can still find and remove them. One query for the originals and one for
     * the blocks, and only when the page contains a repost at all.
     */
    Set<UUID> resharesOfBlockedAuthors(UUID viewerId, List<PostEntity> gated) {
        if (viewerId == null) {
            return Set.of();
        }
        List<PostEntity> reposts = gated.stream()
                .filter(post -> post.getKind() == PostEntity.Kind.REPOST && post.getOriginalPostId() != null)
                .filter(post -> !viewerId.equals(post.getAuthorId()))
                .toList();
        if (reposts.isEmpty()) {
            return Set.of();
        }
        Map<UUID, UUID> originalAuthors = new HashMap<>();
        for (PostEntity original : posts.findOriginalsByIdIn(
                reposts.stream().map(PostEntity::getOriginalPostId).distinct().toList())) {
            originalAuthors.put(original.getId(), original.getAuthorId());
        }
        if (originalAuthors.isEmpty()) {
            return Set.of();
        }
        Set<UUID> blocked = socialGraph.blockedAmong(viewerId, Set.copyOf(originalAuthors.values()));
        if (blocked == null || blocked.isEmpty()) {
            return Set.of();
        }
        Set<UUID> dropped = new java.util.HashSet<>();
        for (PostEntity repost : reposts) {
            UUID originalAuthor = originalAuthors.get(repost.getOriginalPostId());
            if (originalAuthor != null && blocked.contains(originalAuthor)) {
                dropped.add(repost.getId());
            }
        }
        return dropped;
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

    /**
     * The byline of a page post, or null for a post by an account.
     *
     * <p>Resolved through {@link com.nexora.pages.api.PageAccess#summary}, which returns empty for a page that is
     * deleted or not published. A null return therefore means either "not a page post" or "a page post whose page
     * is no longer visible", and the two are <b>not</b> interchangeable — which is why
     * {@link #viewOf(NexoraPrincipal, PostEntity, List, AccountDirectory.Account, String, boolean, List, PollView,
     * PostView.SharedPost, PostView.AuthorPage, PostView.LinkPreview)} decides whether to withhold the operator from
     * {@code post.getAuthorPageId()} rather than from this method's result. See the comment there.
     */
    private PostView.AuthorPage authorPageOf(PostEntity post) {
        UUID pageId = post.getAuthorPageId();
        if (pageId == null) {
            return null;
        }
        return pages.summary(pageId).map(PostService::authorPageOf).orElse(null);
    }

    private static PostView.AuthorPage authorPageOf(com.nexora.pages.api.PageAccess.Summary page) {
        return new PostView.AuthorPage(page.pageId(), page.slug(), page.name(), page.verified(),
                page.avatarMediaId());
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
                sharedPostFor(viewer, post),
                authorPageOf(post),
                linkPreviewsFor(List.of(post)).get(post.getId()));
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

    /**
     * @param authorPage the page byline, or null for a post by an account. When it is present the operator's
     *                   identity is withheld from the result — see the comment at the assignment
     */
    private PostView viewOf(NexoraPrincipal viewer, PostEntity post, List<PostEntityRef> spans,
                            AccountDirectory.Account cachedAuthor, String ownReaction,
                            boolean viewerBookmarked,
                            List<com.nexora.media.api.MediaView> media,
                            PollView poll,
                            PostView.SharedPost originalPost,
                            PostView.AuthorPage authorPage,
                            PostView.LinkPreview linkPreview) {
        AccountDirectory.Account author = cachedAuthor != null
                ? cachedAuthor
                : accounts.findById(post.getAuthorId()).orElse(null);

        // Computed from the row before the operator is withheld below, so the person who published as the page
        // keeps their own controls — the delete affordance a client draws from `isOwn` still appears for them and
        // for nobody else.
        boolean own = viewer != null && !viewer.isAnonymous()
                && viewer.userId().equals(post.getAuthorId());

        /*
         * On a page post the operator is withheld from everybody, including the operator.
         *
         * Which employee published for a brand is not public information, and the cheapest way to guarantee a
         * client never leaks it is to never send it. Withholding it from the operator too is not an oversight: it
         * keeps one shape for the response rather than a viewer-dependent one, so a cached page post cannot leak
         * an identity by being served to the wrong reader, and `isOwn` already carries everything their own client
         * needs to act.
         *
         * `author_id` is still on the row. Moderation, rate limiting, restrictions and audit all read it, because
         * they act on a person and a page cannot answer for anything. This is a projection rule, not missing data.
         *
         * Keyed on the ROW's author_page_id, not on whether `authorPage` resolved — and that distinction is a bug
         * this code had until a smoke assertion caught it. `authorPage` is null when the page is unpublished or
         * deleted, so keying on it meant that unpublishing a page retroactively disclosed the employee who had
         * posted for it: the byline vanished and the operator's handle appeared in its place. That is the worst
         * possible moment for it, because taking a page down is exactly when somebody goes looking for who ran it.
         *
         * So the two questions are separated. "Is this a page post" is a fact about the row and never changes.
         * "Which page, and what is it called" is a lookup that can fail, and when it does the post renders with no
         * author at all.
         */
        boolean byPage = post.getAuthorPageId() != null;

        return new PostView(
                post.getId(),
                byPage ? null : post.getAuthorId(),
                byPage || author == null ? null : author.handle(),
                byPage || author == null ? null : author.displayName(),
                authorPage,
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
                originalPost,
                post.getCommunityId(),
                post.isPendingApproval(),
                locationOf(post),
                post.getState().name(),
                post.getScheduledFor(),
                linkPreview,
                // Only the author can read an archived post at all; the own check is belt and braces so the
                // timestamp can never describe somebody else's archive.
                own ? post.getArchivedAt() : null,
                // Author only, and only for a held post: two small reads, on the rare row that needs them.
                own && post.isPendingApproval()
                        && communityReviewRoute(post) == CommunityModerationRouter.Route.AUTHOR_BLOCKED_ALL,
                // Author only, like archivedAt: nobody else can read a removed post at all (V1078).
                own && post.isRemovedByCommunity()
                        ? new PostView.CommunityRemoval(post.getCommunityRemovalReason().name(),
                                post.getCommunityRemovedAt())
                        : null,
                canChangeStandaloneAudience(viewer, post));
    }

    /**
     * Whether anybody can decide this held community post, given the blocks around its author
     * ({@link CommunityModerationRouter}). Reads at most {@link CommunityModerationRouter#MODERATORS_CHECKED}
     * moderator ids and two block subsets.
     */
    CommunityModerationRouter.Route communityReviewRoute(PostEntity post) {
        UUID communityId = post.getCommunityId();
        if (communityId == null || !post.isPendingApproval()) {
            return CommunityModerationRouter.Route.REVIEWABLE;
        }
        int limit = CommunityModerationRouter.MODERATORS_CHECKED;
        List<UUID> moderators = communities.moderatorIds(communityId, limit);
        if (moderators.isEmpty() || moderators.size() >= limit) {
            return CommunityModerationRouter.route(moderators, Set.of(), Set.of(), limit);
        }
        Set<UUID> either = socialGraph.blockedAmong(post.getAuthorId(), moderators);
        if (either == null || !either.containsAll(moderators)) {
            return CommunityModerationRouter.Route.REVIEWABLE;
        }
        return CommunityModerationRouter.route(moderators, either,
                socialGraph.blockedByAmong(post.getAuthorId(), moderators), limit);
    }

    private static PostView.Location locationOf(PostEntity post) {
        if (post.getLocationName() == null && post.getLocationLat() == null) {
            return null;
        }
        return new PostView.Location(post.getLocationName(),
                post.getLocationLat() == null ? null : post.getLocationLat().doubleValue(),
                post.getLocationLon() == null ? null : post.getLocationLon().doubleValue());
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

    // ------------------------------------------------------------------ PagePerformance

    /**
     * {@inheritDoc}
     *
     * <p>One aggregate query. Deliberately not a page of posts summed in Java: the number of posts a page has
     * published is the one dimension of a successful page that grows without bound, so the loop version gets
     * slower the more the feature is used.
     */
    @Override
    @Transactional(readOnly = true)
    public Totals totalsForPage(UUID pageId, Instant since) {
        if (pageId == null || since == null) {
            return Totals.NONE;
        }
        com.nexora.posts.infrastructure.PageEngagementRow row = posts.sumEngagementByPage(pageId, since);
        if (row == null) {
            // Not expected — an aggregate over no rows still returns a row — but a null here would otherwise
            // surface as an NPE inside a dashboard, where zeros are both correct and what a new page should see.
            return Totals.NONE;
        }
        return new Totals(row.postsOrZero(), row.reactionsOrZero(), row.commentsOrZero(),
                row.sharesOrZero(), row.impressionsOrZero());
    }

    /** Every ordinary author write loads the current row inside this transaction's write lock. */
    private PostEntity lockedOwnedLive(NexoraPrincipal author, UUID postId) {
        PostEntity post = posts.findOwnedLiveForUpdate(postId, author.userId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        requireAuthor(author, post);
        return post;
    }

    private void requireAuthor(NexoraPrincipal actor, PostEntity post) {
        if (!post.getAuthorId().equals(actor.userId())) {
            // 404, not 403. Confirming that a post exists but belongs to someone else is a disclosure,
            // and the id space is guessable enough to matter.
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
    }

    /**
     * The delete gate: the account that published it, or an {@code ADMIN} of the page it was published as.
     *
     * <p>Editing stays strictly with the author — {@link #edit} still calls {@link #requireAuthor} — and that
     * asymmetry is deliberate. Editing puts new words in somebody else's byline; deleting only removes words the
     * page already published, and a page that cannot take down a post by a departed editor has no way to correct
     * itself. Every other platform reaches the same split for the same reason.
     *
     * <p>{@code ADMIN} rather than {@code EDITOR}: an editor can publish and can delete their own, which is
     * {@link #requireAuthor}'s branch. Letting any editor delete any other editor's post makes a contractor able
     * to erase a brand's history, which is the failure {@link com.nexora.pages.api.PageRole}'s own comment is
     * about.
     *
     * <p>Refuses with the same {@code 404} for the same reason: a stranger must not learn that the post exists.
     */
    private void requireAuthorOrPageAdmin(NexoraPrincipal actor, PostEntity post) {
        if (post.getAuthorId().equals(actor.userId())) {
            return;
        }
        UUID pageId = post.getAuthorPageId();
        if (pageId != null
                && pages.rolesOf(actor.userId()).get(pageId) == com.nexora.pages.api.PageRole.ADMIN) {
            log.info("Post {} is being deleted by page {} admin {}, not by its author",
                    post.getId(), pageId, actor.userId());
            return;
        }
        throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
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
    /**
     * @param authorPageId publish as this page rather than as the account. Null for an ordinary post.
     *                     <p>Mutually exclusive with {@code communityId}, and the audience must be
     *                     {@code PUBLIC} or absent. Both are refused rather than reconciled — see
     *                     {@link #create}.
     */
    public record CreatePostCommand(
            String body,
            Audience audience,
            PostEntity.ReplySettings replySettings,
            boolean allowReshare,
            String language,
            List<UUID> customAudienceUserIds,
            List<UUID> mediaAssetIds,
            PollService.CreatePollCommand poll,
            UUID communityId,
            UUID authorPageId,
            PostEntity.Kind kindOverride,
            LocationInput location,
            String feeling,
            Instant scheduledFor,
            UUID eventId
    ) {
        /** The shape before event discussions (V1062): not in an event. */
        public CreatePostCommand(String body, Audience audience, PostEntity.ReplySettings replySettings,
                                 boolean allowReshare, String language, List<UUID> customAudienceUserIds,
                                 List<UUID> mediaAssetIds, PollService.CreatePollCommand poll, UUID communityId,
                                 UUID authorPageId, PostEntity.Kind kindOverride, LocationInput location,
                                 String feeling, Instant scheduledFor) {
            this(body, audience, replySettings, allowReshare, language, customAudienceUserIds, mediaAssetIds, poll,
                    communityId, authorPageId, kindOverride, location, feeling, scheduledFor, null);
        }

        /** The shape before location, feeling and scheduling existed; all three absent. */
        public CreatePostCommand(String body, Audience audience, PostEntity.ReplySettings replySettings,
                                 boolean allowReshare, String language, List<UUID> customAudienceUserIds,
                                 List<UUID> mediaAssetIds, PollService.CreatePollCommand poll, UUID communityId,
                                 UUID authorPageId, PostEntity.Kind kindOverride) {
            this(body, audience, replySettings, allowReshare, language, customAudienceUserIds, mediaAssetIds, poll,
                    communityId, authorPageId, kindOverride, null, null, null);
        }

        /**
         * An ordinary post, outside any community and by an account rather than a page.
         *
         * <p>Kept so the eight-argument shape still compiles at the call sites that predate community posting,
         * and so "no community" is expressed by choosing this factory rather than by remembering to pass null.
         */
        public static CreatePostCommand ordinary(String body, Audience audience,
                                                 PostEntity.ReplySettings replySettings,
                                                 boolean allowReshare, String language,
                                                 List<UUID> customAudienceUserIds,
                                                 List<UUID> mediaAssetIds,
                                                 PollService.CreatePollCommand poll) {
            return new CreatePostCommand(body, audience, replySettings, allowReshare, language,
                    customAudienceUserIds, mediaAssetIds, poll, null, null, null);
        }

        /** Never prints the body. */
        @Override
        public String toString() {
            return "CreatePostCommand[audience=%s, replySettings=%s, media=%d, poll=%s, community=%s, "
                    + "page=%s, kindOverride=%s, location=%s, feeling=%s, scheduledFor=%s, event=%s]"
                    .formatted(audience, replySettings,
                            mediaAssetIds == null ? 0 : mediaAssetIds.size(),
                            poll != null, communityId, authorPageId, kindOverride, location != null, feeling,
                            scheduledFor, eventId);
        }
    }

    // ------------------------------------------------------------------ PostComposition

    /**
     * Publishes the post that backs a short video.
     *
     * <p>Delegates to {@link #create} rather than reimplementing it, which is the whole reason
     * {@link com.nexora.posts.api.PostComposition} is worth having: the rate limit, the posting restriction,
     * the body length check, the audience ceiling, the media ownership check, the SimHash signal and the
     * {@code PostCreated} event all apply unchanged. A second publish path would be a second place for any one
     * of those to be missing.
     *
     * <p>The only thing it adds is the {@code kind}, because {@link #kindFor} would derive {@code IMAGE} from a
     * single attached asset and a short video is not an image post.
     */
    @Transactional
    public UUID publishCompanion(NexoraPrincipal author,
                                 com.nexora.posts.api.PostComposition.CompanionPost command) {
        PostEntity.Kind kind = switch (command.kind()) {
            case SHORT_VIDEO -> PostEntity.Kind.SHORT_VIDEO;
        };
        PostView published = create(author, new CreatePostCommand(
                command.caption(),
                command.audience(),
                // EVERYONE rather than the author's choice, because the companion post has no composer to
                // choose in. The immersive surface's own comment affordance goes through the post, so a
                // narrower default here would silently disable comments on every short video.
                PostEntity.ReplySettings.EVERYONE,
                true,
                command.language(),
                List.of(),
                command.mediaAssetId() == null ? List.of() : List.of(command.mediaAssetId()),
                null,
                null,
                null,
                kind));
        return published.id();
    }

    /**
     * Soft-deletes a companion post on its author's behalf.
     *
     * <p>Delegates to the ordinary owner-scoped delete, so the author check, the media detach and the
     * {@code PostDeleted} event are the same ones a user-initiated delete performs. Idempotent, because the
     * caller's own delete is.
     */
    @Transactional
    public void deleteCompanion(NexoraPrincipal author, UUID postId) {
        if (postId == null) {
            return;
        }
        try {
            delete(author, postId);
        } catch (NexoraException e) {
            if (e.code() != ErrorCode.POST_NOT_FOUND) {
                throw e;
            }
            // Already gone. The video row is being deleted in the same transaction, so an absent companion is
            // the expected outcome of a retry rather than an error worth surfacing.
            log.debug("Companion post {} was already absent", postId);
        }
    }

    /**
     * Reports a near-duplicate body to the security signal sink: about the author, aggregated per author per hash
     * per day. Counts only; never the text.
     */
    private void reportDuplicate(UUID authorId, long simhash, long otherAuthors) {
        com.nexora.platform.security.signal.SecuritySignals sink = signals.getIfAvailable();
        if (sink == null) {
            return;
        }
        String day = clock.instant().toString().substring(0, 10);
        sink.record(com.nexora.platform.security.signal.SecuritySignals.Signal.about(
                com.nexora.platform.security.signal.SignalType.DUPLICATE_CONTENT, authorId,
                Math.min(1.0, 0.2 + 0.1 * otherAuthors), "post-simhash",
                java.util.Map.of("surface", "post", "otherAuthors", Long.toString(otherAuthors)),
                "DUPLICATE_POST:" + authorId + ":" + simhash + ":" + day));
    }

    /** The limits in effect now, runtime overrides applied ({@code PUT /api/v1/admin/config}). */
    private NexoraProperties.Limits limits() {
        return effectiveLimits.current();
    }
}
