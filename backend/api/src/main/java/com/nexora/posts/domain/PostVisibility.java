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
 * <p>This is a thin adapter, not a second evaluator. It supplies the two inputs the privacy module cannot:
 * whether the viewer is a member of a {@code CUSTOM} audience, which lives in a table {@code posts} owns, and
 * the post's safety label, which lives in a table {@code moderation} owns.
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

    public PostVisibility(PrivacyDecisionService privacy,
                          VisibilityEvaluator evaluator,
                          AccountDirectory accounts,
                          CustomAudienceMemberRepository customAudience,
                          com.nexora.moderation.api.ContentSafety contentSafety) {
        this.privacy = privacy;
        this.evaluator = evaluator;
        this.accounts = accounts;
        this.customAudience = customAudience;
        this.contentSafety = contentSafety;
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
                labelFor(post.getId()), ErrorCode.POST_NOT_FOUND);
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
     */
    public com.nexora.privacy.api.ContentLabel labelFor(UUID postId) {
        return contentSafety
                .labelFor(com.nexora.moderation.api.ContentSafety.ContentType.POST, postId)
                .map(PostVisibility::translate)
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
        if (postIds == null || postIds.isEmpty()) {
            return java.util.Map.of();
        }
        java.util.Map<UUID, com.nexora.privacy.api.ContentLabel> translated =
                new java.util.LinkedHashMap<>();
        contentSafety.labelsFor(com.nexora.moderation.api.ContentSafety.ContentType.POST, postIds)
                .forEach((postId, label) -> translated.put(postId, translate(label)));
        return java.util.Map.copyOf(translated);
    }

    private static com.nexora.privacy.api.ContentLabel translate(
            com.nexora.moderation.api.ContentSafety.Label label) {
        return new com.nexora.privacy.api.ContentLabel(
                label.hidesContent(), label.requiresAdult(), label.interstitial());
    }
}
