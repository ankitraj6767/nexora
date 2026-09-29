package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.CustomAudienceMemberRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.socialgraph.api.Relationship;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

/**
 * The one place a post's visibility is decided.
 *
 * <p>Extracted so that the read endpoints, the reaction path and the comment path all ask the same question
 * the same way. Before this existed the logic lived inline in {@code PostService}, which was fine until a
 * second caller needed it — and "a second caller reimplements the check slightly differently" is how
 * visibility bugs are actually born.
 *
 * <p>This is a thin adapter, not a second evaluator. It supplies the three inputs the privacy module cannot:
 * whether the viewer is a member of a {@code CUSTOM} audience, which lives in a table {@code posts} owns; the
 * post's safety label, which lives in a table {@code moderation} owns; and whether the community a post was
 * written into admits the viewer, which lives in tables {@code communities} owns.
 *
 * <h2>Being the single place is what makes the label stage real</h2>
 * The label stage was added to {@link VisibilityEvaluator} before anything passed a label, which made it inert:
 * a removal was recorded, enforcement reported success, and the post stayed readable. The smoke suite caught it
 * because it asserts the post 404s through the ordinary read path rather than asserting that a row exists.
 *
 * <p>Wiring it here rather than at each call site is the reason there is one fix and not four — the read
 * endpoints, the reaction path and the comment path all come through this method.
 */
@Component
public class PostVisibility {

    private final PrivacyDecisionService privacy;
    private final VisibilityEvaluator evaluator;
    private final AccountDirectory accounts;
    private final CustomAudienceMemberRepository customAudience;
    private final com.nexora.moderation.api.ContentSafety contentSafety;
    private final com.nexora.communities.api.CommunityAccess communities;
    private final com.nexora.events.api.EventDiscussionAccess eventDiscussions;

    /**
     * Without the event stage — for callers (tests) that predate event discussions. Every event post is withheld,
     * which is the fail-closed direction.
     */
    public PostVisibility(PrivacyDecisionService privacy,
                          VisibilityEvaluator evaluator,
                          AccountDirectory accounts,
                          CustomAudienceMemberRepository customAudience,
                          com.nexora.moderation.api.ContentSafety contentSafety,
                          com.nexora.communities.api.CommunityAccess communities) {
        this(privacy, evaluator, accounts, customAudience, contentSafety, communities,
                (eventId, viewer) -> com.nexora.events.api.EventDiscussionStanding.HIDDEN);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public PostVisibility(PrivacyDecisionService privacy,
                          VisibilityEvaluator evaluator,
                          AccountDirectory accounts,
                          CustomAudienceMemberRepository customAudience,
                          com.nexora.moderation.api.ContentSafety contentSafety,
                          com.nexora.communities.api.CommunityAccess communities,
                          com.nexora.events.api.EventDiscussionAccess eventDiscussions) {
        this.privacy = privacy;
        this.evaluator = evaluator;
        this.accounts = accounts;
        this.customAudience = customAudience;
        this.contentSafety = contentSafety;
        this.communities = communities;
        this.eventDiscussions = eventDiscussions;
    }

    /**
     * This viewer's standing in an event's discussion thread — the event half of the container gate for a post
     * with an {@code event_id}. Exposed so the write paths ask the same question the read gate does.
     */
    @Transactional(readOnly = true)
    public com.nexora.events.api.EventDiscussionStanding eventStanding(UUID eventId, NexoraPrincipal viewer) {
        return eventDiscussions.standing(eventId, viewer);
    }

    /**
     * The container gate for one post, including the event stage that {@link #communityGateFor} cannot answer
     * from an id alone (an event's visibility needs the viewer's relationship to its host, so it needs the
     * principal). For a post outside an event this is exactly {@link #communityGateFor}.
     */
    public com.nexora.privacy.api.CommunityGate containerGateFor(PostEntity post, NexoraPrincipal viewer) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        com.nexora.privacy.api.CommunityGate gate = communityGateFor(post, viewerId);
        if (post.getEventId() == null || post.isArchived() || post.isScheduled()) {
            return gate;
        }
        return eventDiscussions.standing(post.getEventId(), viewer).canRead()
                ? com.nexora.privacy.api.CommunityGate.READABLE
                : com.nexora.privacy.api.CommunityGate.WITHHELD;
    }

    /**
     * {@link #communityGatesFor(java.util.Collection, UUID)} plus the event stage, batched per event: a page touches
     * a handful of distinct events at most, so the cost is bounded by the number of events rather than posts.
     */
    @Transactional(readOnly = true)
    public java.util.Map<UUID, com.nexora.privacy.api.CommunityGate> containerGatesFor(
            java.util.Collection<PostEntity> posts, NexoraPrincipal viewer) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        java.util.Map<UUID, com.nexora.privacy.api.CommunityGate> gates = communityGatesFor(posts, viewerId);
        if (posts == null || posts.isEmpty()) {
            return gates;
        }
        java.util.Map<UUID, Boolean> readable = new java.util.HashMap<>();
        for (PostEntity post : posts) {
            if (post.getEventId() == null || post.isArchived() || post.isScheduled()) {
                continue;
            }
            boolean canRead = readable.computeIfAbsent(post.getEventId(),
                    id -> eventDiscussions.standing(id, viewer).canRead());
            gates.put(post.getId(), canRead
                    ? com.nexora.privacy.api.CommunityGate.READABLE
                    : com.nexora.privacy.api.CommunityGate.WITHHELD);
        }
        return gates;
    }

    /** Decides whether this viewer may see this post. */
    @Transactional(readOnly = true)
    public PrivacyDecision decide(NexoraPrincipal viewer, PostEntity post) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();

        boolean customMember = post.getAudience() == Audience.CUSTOM
                && viewerId != null
                && customAudience.isMember(post.getId(), viewerId);

        AccountDirectory.Account author = accounts.findById(post.getAuthorId()).orElse(null);
        Relationship relationship = privacy.relationshipFor(viewer, post.getAuthorId());
        PrivacySettings settings = privacy.settingsOf(post.getAuthorId());

        return evaluator.evaluateContent(viewer, author, relationship, settings,
                post.getAudience(), customMember, post.isDeleted(),
                labelFor(post.getId(), viewer), containerGateFor(post, viewer),
                ErrorCode.POST_NOT_FOUND);
    }

    /**
     * Whether the community a post lives in admits this viewer, and whether a held post is visible to them.
     *
     * <h2>Two questions, one answer, deliberately</h2>
     * Container membership and approval state are folded into one gate because they fail the same way: both
     * withhold the post as a {@code 404}, and both are questions about the community rather than about the
     * author. Keeping them apart would mean two stages in the evaluator that can only ever both be checked.
     *
     * <h2>Why a held post is withheld rather than 403</h2>
     * A post awaiting approval has not been published. Somebody who is not its author and not a moderator has
     * no basis to know it was ever written — telling them it exists but is under review would leak both the
     * post and the fact that the author is being moderated. The author is handled upstream: the evaluator's
     * author short-circuit runs before this stage, so an author always reads their own held post, which is what
     * lets a community with approval on avoid looking like it silently discards posts.
     *
     * <h2>Bans do not affect reading</h2>
     * Consistent with {@code communities}: {@code canReadContent} is not ban-aware, and a banned ex-member of a
     * {@code PUBLIC} community can still read it. Re-deriving a stricter rule here would make a post's
     * visibility disagree with its community's, which is the kind of divergence that is discovered as a support
     * ticket rather than a test failure.
     */
    public com.nexora.privacy.api.CommunityGate communityGateFor(PostEntity post, UUID viewerId) {
        if (post.isArchived()) {
            // Archived by its author (V1060): hidden from everybody else without being deleted. Same stage and the
            // same reasoning as a scheduled post below — the author short-circuit runs first, so the author still
            // reads it (the archive list, unarchive), and nobody else learns it exists.
            return com.nexora.privacy.api.CommunityGate.WITHHELD;
        }
        if (post.isScheduled()) {
            // Not published yet. Withheld from everybody through the same stage that withholds a held community
            // post, and for the same reason: the evaluator's author short-circuit runs first, so the author reads
            // their own scheduled post and nobody else learns it exists. Checked before the community lookup so
            // no stage below can re-admit it.
            return com.nexora.privacy.api.CommunityGate.WITHHELD;
        }
        if (post.getEventId() != null) {
            // An event discussion post (V1062). Its container is the event, whose visibility needs the viewer's
            // principal rather than an id — containerGateFor answers it. Failing closed here means a caller that
            // reaches this overload directly can never make an event post readable by its audience alone.
            return com.nexora.privacy.api.CommunityGate.WITHHELD;
        }
        UUID communityId = post.getCommunityId();

        if (communityId == null) {
            // `posts_post_pending_needs_community` makes this shape unreachable, but an unreachable state that
            // would be world-readable if it ever occurred is worth failing closed on rather than trusting.
            return post.isPendingApproval()
                    ? com.nexora.privacy.api.CommunityGate.WITHHELD
                    : com.nexora.privacy.api.CommunityGate.NOT_APPLICABLE;
        }

        if (!communities.canReadContent(communityId, viewerId)) {
            return com.nexora.privacy.api.CommunityGate.WITHHELD;
        }
        if (post.isPendingApproval()) {
            boolean moderator = viewerId != null
                    && communities.roleOf(communityId, viewerId)
                            .filter(com.nexora.communities.api.CommunityRole::canModerate)
                            .isPresent();
            return moderator
                    ? com.nexora.privacy.api.CommunityGate.READABLE
                    : com.nexora.privacy.api.CommunityGate.WITHHELD;
        }
        return com.nexora.privacy.api.CommunityGate.READABLE;
    }

    /**
     * Container gates for a page of posts.
     *
     * <p>Batched by <em>community</em> rather than by post, which is the distinction that makes it affordable:
     * a feed page of twenty posts touches a handful of distinct communities at most, and usually one or none.
     * So the cost is bounded by the number of communities on the page, not by its length — that is the property
     * {@code QueryCountAssertion} is protecting, and a per-post loop would violate it.
     *
     * <p>Held posts are resolved per post rather than per community, because approval state is a property of
     * the post. The moderator lookup is done once per community for the same reason as above.
     */
    @Transactional(readOnly = true)
    public java.util.Map<UUID, com.nexora.privacy.api.CommunityGate> communityGatesFor(
            java.util.Collection<PostEntity> posts, UUID viewerId) {
        java.util.Map<UUID, com.nexora.privacy.api.CommunityGate> gates =
                new java.util.LinkedHashMap<>();
        if (posts == null || posts.isEmpty()) {
            return gates;
        }

        // Per community, resolved once: may the viewer read its contents, and do they moderate it.
        java.util.Map<UUID, Boolean> readable = new java.util.HashMap<>();
        java.util.Map<UUID, Boolean> moderates = new java.util.HashMap<>();

        for (PostEntity post : posts) {
            if (post.isArchived() || post.isScheduled()) {
                // See communityGateFor: an archived or scheduled post is readable by its author alone.
                gates.put(post.getId(), com.nexora.privacy.api.CommunityGate.WITHHELD);
                continue;
            }
            if (post.getEventId() != null) {
                // Fail closed; containerGatesFor overlays the real event decision. See communityGateFor.
                gates.put(post.getId(), com.nexora.privacy.api.CommunityGate.WITHHELD);
                continue;
            }
            UUID communityId = post.getCommunityId();
            if (communityId == null) {
                gates.put(post.getId(), post.isPendingApproval()
                        ? com.nexora.privacy.api.CommunityGate.WITHHELD
                        : com.nexora.privacy.api.CommunityGate.NOT_APPLICABLE);
                continue;
            }

            boolean canRead = readable.computeIfAbsent(communityId,
                    id -> communities.canReadContent(id, viewerId));
            if (!canRead) {
                gates.put(post.getId(), com.nexora.privacy.api.CommunityGate.WITHHELD);
                continue;
            }
            if (post.isPendingApproval()) {
                boolean moderator = moderates.computeIfAbsent(communityId, id -> viewerId != null
                        && communities.roleOf(id, viewerId)
                                .filter(com.nexora.communities.api.CommunityRole::canModerate)
                                .isPresent());
                gates.put(post.getId(), moderator
                        ? com.nexora.privacy.api.CommunityGate.READABLE
                        : com.nexora.privacy.api.CommunityGate.WITHHELD);
                continue;
            }
            gates.put(post.getId(), com.nexora.privacy.api.CommunityGate.READABLE);
        }
        return gates;
    }

    /** Decides, and throws the mapped error when denied. */
    @Transactional(readOnly = true)
    public void enforce(NexoraPrincipal viewer, PostEntity post) {
        decide(viewer, post).enforce();
    }

    /**
     * Translates a moderation label into the narrow shape the evaluator takes.
     *
     * <p>The translation exists so {@code privacy} does not import {@code moderation} — which would be a cycle,
     * since report intake gates its target through the privacy service. Three booleans is a small enough
     * contract that the mapping is obviously right.
     *
     * <p>Overload without a viewer, for the callers that have no reader in scope. It passes a null country, which
     * {@code Label.withheldIn} treats as "withhold if geo-blocked at all" — see that method for why the unknown
     * case errs that way. A caller that does have a viewer should use {@link #labelFor(UUID, NexoraPrincipal)}.
     */
    public com.nexora.privacy.api.ContentLabel labelFor(UUID postId) {
        return labelFor(postId, null);
    }

    /** As {@link #labelFor(UUID)}, resolving the geo restriction against this viewer's country. */
    public com.nexora.privacy.api.ContentLabel labelFor(UUID postId, NexoraPrincipal viewer) {
        String viewerCountry = countryOf(viewer);
        return contentSafety
                .labelFor(com.nexora.moderation.api.ContentSafety.ContentType.POST, postId)
                .map(label -> translate(label, viewerCountry))
                .orElse(null);
    }

    /**
     * Labels for a page of posts, in one query.
     *
     * <p>The batch form matters more than it looks: without it the label stage costs one query per post, so it
     * would end up skipped on list surfaces — and a safety label that applies on a post's own page but not in
     * the feed is not a safety label.
     */
    @Transactional(readOnly = true)
    public java.util.Map<UUID, com.nexora.privacy.api.ContentLabel> labelsFor(
            java.util.Collection<UUID> postIds) {
        return labelsFor(postIds, null);
    }

    /** As {@link #labelsFor(java.util.Collection)}, resolving geo restrictions against this viewer. */
    @Transactional(readOnly = true)
    public java.util.Map<UUID, com.nexora.privacy.api.ContentLabel> labelsFor(
            java.util.Collection<UUID> postIds, NexoraPrincipal viewer) {
        if (postIds == null || postIds.isEmpty()) {
            return java.util.Map.of();
        }
        String viewerCountry = countryOf(viewer);
        java.util.Map<UUID, com.nexora.privacy.api.ContentLabel> translated =
                new java.util.LinkedHashMap<>();
        contentSafety.labelsFor(com.nexora.moderation.api.ContentSafety.ContentType.POST, postIds)
                .forEach((postId, label) -> translated.put(postId, translate(label, viewerCountry)));
        return java.util.Map.copyOf(translated);
    }

    /**
     * The viewer's declared country, or null.
     *
     * <p>Read from the account rather than from a header or an IP, which is the same stance
     * {@code EvaluationContext} takes for flag targeting and for the same reason: a client-supplied country would
     * let a reader opt out of a geo restriction by editing a request.
     *
     * <p>Null for an anonymous reader, who has no account to carry one. That means an anonymous reader is treated
     * as being potentially inside every restricted jurisdiction, which is the correct reading for content under a
     * legal restriction.
     */
    private static String countryOf(NexoraPrincipal viewer) {
        // Read off the principal, which already carries it — no extra query on a read path, and no chance of
        // this gate disagreeing with the story, comment or search gate about the same viewer's country. The
        // first version of this looked the account up through AccountDirectory, which was both a query per
        // read and three more copies of the same lookup waiting to be written.
        return viewer == null || viewer.isAnonymous() ? null : viewer.countryCode();
    }

    /**
     * Folds the geo restriction into {@code hidesContent}.
     *
     * <p>Deliberately not carried as a fourth boolean on {@code ContentLabel}. From a reader's side a removal and
     * a geo restriction are the same experience, and a distinct flag would let a caller surface which one applied
     * — telling a reader in a restricted jurisdiction that the content exists and is being withheld from them.
     */
    private static com.nexora.privacy.api.ContentLabel translate(
            com.nexora.moderation.api.ContentSafety.Label label, String viewerCountry) {
        return new com.nexora.privacy.api.ContentLabel(
                label.withholdsFrom(viewerCountry), label.requiresAdult(), label.interstitial());
    }
}
