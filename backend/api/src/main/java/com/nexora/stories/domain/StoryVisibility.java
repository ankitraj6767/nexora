package com.nexora.stories.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.ContentLabel;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.socialgraph.api.Relationship;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The one place a story's visibility is decided.
 *
 * <p>A thin adapter over {@link VisibilityEvaluator}, exactly as {@code PostVisibility} is. It supplies the
 * two things {@code privacy} cannot know — the story's safety label, which {@code moderation} owns — and one
 * thing the evaluator has no concept of: expiry.
 *
 * <h2>Expiry is a story's own gate and is applied here, not in the evaluator</h2>
 * The evaluator's stages are about <em>who</em> may see something. Expiry is about <em>when</em>, applies to
 * nothing else in the product, and has an author exception that the evaluator's author short-circuit already
 * expresses. Adding a time stage to the shared evaluator for one content type would put a null-valued
 * parameter on every other call site.
 *
 * <p>So the composition is: expiry first for a non-author (an expired story is gone, whatever the audience
 * said), then the shared gate. An expired story denies with {@code STORY_EXPIRED} rather than
 * {@code STORY_NOT_FOUND} — a deliberate exception to the 404-over-403 rule, because by the time somebody
 * has a story's id they were almost always shown it, and telling them it vanished when it in fact ran out is
 * the difference between a client that stops and a client that retries.
 */
@Component
public class StoryVisibility {

    private final PrivacyDecisionService privacy;
    private final VisibilityEvaluator evaluator;
    private final AccountDirectory accounts;
    private final ContentSafety contentSafety;
    private final Clock clock;

    public StoryVisibility(PrivacyDecisionService privacy,
                           VisibilityEvaluator evaluator,
                           AccountDirectory accounts,
                           ContentSafety contentSafety,
                           Clock clock) {
        this.privacy = privacy;
        this.evaluator = evaluator;
        this.accounts = accounts;
        this.contentSafety = contentSafety;
        this.clock = clock;
    }

    /** Decides whether this viewer may see this story. */
    @Transactional(readOnly = true)
    public PrivacyDecision decide(NexoraPrincipal viewer, StoryEntity story) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        boolean isAuthor = viewerId != null && viewerId.equals(story.getAuthorId());

        if (!isAuthor && story.hasExpired(clock.instant())) {
            return PrivacyDecision.denyForbidden(ErrorCode.STORY_EXPIRED,
                    PrivacyDecision.Rule.NONE, "STORY_EXPIRED");
        }

        AccountDirectory.Account author = accounts.findById(story.getAuthorId()).orElse(null);
        Relationship relationship = privacy.relationshipFor(viewer, story.getAuthorId());
        PrivacySettings settings = privacy.settingsOf(story.getAuthorId());

        return evaluator.evaluateContent(viewer, author, relationship, settings,
                story.getAudience(),
                // A story has no CUSTOM audience — see StoryEntity#audienceIsPermitted — so there is no
                // per-item member list to consult and false is the only honest value.
                false,
                story.isDeleted(),
                labelFor(story.getId()),
                ErrorCode.STORY_NOT_FOUND);
    }

    /** Decides, and throws the mapped error when denied. */
    @Transactional(readOnly = true)
    public void enforce(NexoraPrincipal viewer, StoryEntity story) {
        decide(viewer, story).enforce();
    }

    /**
     * Filters a set of stories to those this viewer may see, in a fixed number of queries.
     *
     * <p>What makes the tray affordable. The relationship, settings and label loads are hoisted per
     * <em>author</em> rather than per story, because a tray of thirty frames is usually five or six authors —
     * so the cost tracks the number of people, not the number of frames.
     *
     * <p>Denied stories are dropped rather than throwing. One unreadable frame in a set must not fail the
     * whole read, and a story whose author blocked the viewer mid-session is the ordinary case rather than an
     * error.
     */
    @Transactional(readOnly = true)
    public List<StoryEntity> visible(NexoraPrincipal viewer, List<StoryEntity> stories) {
        if (stories.isEmpty()) {
            return List.of();
        }
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        java.time.Instant now = clock.instant();

        java.util.Set<UUID> authorIds = new java.util.LinkedHashSet<>();
        stories.forEach(story -> authorIds.add(story.getAuthorId()));

        Map<UUID, AccountDirectory.Account> authors = new LinkedHashMap<>();
        accounts.findAllById(authorIds).forEach(a -> authors.put(a.userId(), a));
        Map<UUID, PrivacySettings> settings = privacy.settingsOf(authorIds);
        Map<UUID, Relationship> relationships = new LinkedHashMap<>();
        for (UUID authorId : authorIds) {
            relationships.put(authorId, privacy.relationshipFor(viewer, authorId));
        }
        Map<UUID, ContentLabel> labels = labelsFor(
                stories.stream().map(StoryEntity::getId).toList());

        List<StoryEntity> allowed = new java.util.ArrayList<>(stories.size());
        for (StoryEntity story : stories) {
            boolean isAuthor = viewerId != null && viewerId.equals(story.getAuthorId());
            if (!isAuthor && story.hasExpired(now)) {
                continue;
            }
            PrivacyDecision decision = evaluator.evaluateContent(
                    viewer,
                    authors.get(story.getAuthorId()),
                    relationships.get(story.getAuthorId()),
                    settings.get(story.getAuthorId()),
                    story.getAudience(),
                    false,
                    story.isDeleted(),
                    labels.get(story.getId()),
                    ErrorCode.STORY_NOT_FOUND);
            if (decision.isAllowed()) {
                allowed.add(story);
            }
        }
        return List.copyOf(allowed);
    }

    /**
     * Translates a moderation label into the shape the evaluator takes.
     *
     * <p>The translation exists so {@code privacy} does not import {@code moderation}, which would be a
     * cycle. Identical to {@code PostVisibility}'s, and duplicated rather than shared for a reason worth
     * stating: sharing it would need a class that both modules import, and the natural home for that class is
     * {@code privacy} — which is the import we are avoiding.
     */
    public ContentLabel labelFor(UUID storyId) {
        return contentSafety.labelFor(ContentSafety.ContentType.STORY, storyId)
                .map(StoryVisibility::translate)
                .orElse(null);
    }

    /** Labels for a set of stories, in one query. Without this the label stage gets skipped on the tray. */
    @Transactional(readOnly = true)
    public Map<UUID, ContentLabel> labelsFor(Collection<UUID> storyIds) {
        if (storyIds == null || storyIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, ContentLabel> translated = new LinkedHashMap<>();
        contentSafety.labelsFor(ContentSafety.ContentType.STORY, storyIds)
                .forEach((storyId, label) -> translated.put(storyId, translate(label)));
        return Map.copyOf(translated);
    }

    private static ContentLabel translate(ContentSafety.Label label) {
        return new ContentLabel(label.hidesContent(), label.requiresAdult(), label.interstitial());
    }
}
