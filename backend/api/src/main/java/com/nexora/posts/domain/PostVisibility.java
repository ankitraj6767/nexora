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
 * <p>This is a thin adapter, not a second evaluator. All it adds to
 * {@link VisibilityEvaluator} is the one input the privacy module cannot supply: whether the viewer is a
 * member of a {@code CUSTOM} audience, which lives in a table {@code posts} owns.
 */
@Component
public class PostVisibility {

    private final PrivacyDecisionService privacy;
    private final VisibilityEvaluator evaluator;
    private final AccountDirectory accounts;
    private final CustomAudienceMemberRepository customAudience;

    public PostVisibility(PrivacyDecisionService privacy,
                          VisibilityEvaluator evaluator,
                          AccountDirectory accounts,
                          CustomAudienceMemberRepository customAudience) {
        this.privacy = privacy;
        this.evaluator = evaluator;
        this.accounts = accounts;
        this.customAudience = customAudience;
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
                post.getAudience(), customMember, post.isDeleted(), ErrorCode.POST_NOT_FOUND);
    }

    /** Decides, and throws the mapped error when denied. */
    @Transactional(readOnly = true)
    public void enforce(NexoraPrincipal viewer, PostEntity post) {
        decide(viewer, post).enforce();
    }
}
