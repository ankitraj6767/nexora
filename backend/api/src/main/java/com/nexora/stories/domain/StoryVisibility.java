package com.nexora.stories.domain;

import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.ContentLabel;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The one place a story's visibility is decided.
 *
 * <h2>It does not run the visibility algorithm, and that is deliberate</h2>
 * An earlier version of this class called {@link com.nexora.privacy.domain.VisibilityEvaluator} directly, which made
 * it a fourth place in the codebase that decides what a viewer may see.
 * {@code ModuleBoundaryArchTest.onlyKnownCallersReachTheEvaluator} pins that list at three and failed — correctly.
 *
 * <p>The fix was not to add an entry to the list. It was to notice that the only reason the evaluator was needed
 * here is the <b>label</b> stage: {@code PrivacyDecisionService.canViewContent} did not take a
 * {@link ContentLabel}, so going through the port would have silently dropped safety-label enforcement and left a
 * moderated story readable. So the port gained an overload that takes one, and this class went back to being an
 * adapter.
 *
 * <p>What it supplies is the two things {@code privacy} cannot know: the story's safety label, which
 * {@code moderation} owns, and expiry, which is a concept no other content type has.
 *
 * <h2>Expiry is applied here, not in the evaluator</h2>
 * The evaluator's stages are about <em>who</em> may see something. Expiry is about <em>when</em>, applies to nothing
 * else in the product, and has an author exception the evaluator's author short-circuit already expresses. Adding a
 * time stage to the shared algorithm for one content type would put a null-valued parameter on every other call
 * site.
 *
 * <p>So the composition is: expiry first for a non-author, then the shared gate. An expired story denies with
 * {@code STORY_EXPIRED} rather than {@code STORY_NOT_FOUND} — a deliberate exception to the 404-over-403 rule,
 * because by the time somebody holds a story's id they were almost always shown it, and telling them it vanished
 * when it in fact ran out is the difference between a client that stops and a client that retries.
 */
@Component
public class StoryVisibility {

    private final PrivacyDecisionService privacy;
    private final ContentSafety contentSafety;
    private final Clock clock;

    public StoryVisibility(PrivacyDecisionService privacy,
                           ContentSafety contentSafety,
                           Clock clock) {
        this.privacy = privacy;
        this.contentSafety = contentSafety;
        this.clock = clock;
    }

    /** Decides whether this viewer may see this story. */
    @Transactional(readOnly = true)
    public PrivacyDecision decide(NexoraPrincipal viewer, StoryEntity story) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        boolean isAuthor = viewerId != null && viewerId.equals(story.getAuthorId());

        if (story.isDeleted()) {
            return PrivacyDecision.denyNotFound(ErrorCode.STORY_NOT_FOUND,
                    PrivacyDecision.Rule.DELETED, "ITEM_DELETED");
        }
        if (!isAuthor && story.hasExpired(clock.instant())) {
            return PrivacyDecision.denyForbidden(ErrorCode.STORY_EXPIRED,
                    PrivacyDecision.Rule.NONE, "STORY_EXPIRED");
        }

        return privacy.canViewContent(viewer, story.getAuthorId(), story.getAudience(),
                // A story has no CUSTOM audience — see StoryEntity#audienceIsPermitted — so there is no per-item
                // member list to consult and false is the only honest value.
                false,
                labelFor(story.getId(), countryOf(viewer)),
                ErrorCode.STORY_NOT_FOUND);
    }

    /** Decides, and throws the mapped error when denied. */
    @Transactional(readOnly = true)
    public void enforce(NexoraPrincipal viewer, StoryEntity story) {
        decide(viewer, story).enforce();
    }

    /**
     * Filters a set of stories to those this viewer may see.
     *
     * <p>Labels are loaded in one batch for the whole set, which is what keeps the label stage affordable on the
     * tray — a per-story lookup would cost one query per frame, so the stage would end up skipped on list surfaces,
     * and a safety label that applies on a story's own page but not in the tray is not a safety label.
     *
     * <p>The audience gate itself is asked per story rather than batched. That is a deliberate cost: the batch form
     * on the port takes one audience per author, and stories from the same author can carry different audiences —
     * so batching would mean either evaluating the narrowest for all of them, which hides frames the viewer may
     * see, or the widest, which leaks. A tray is a handful of frames per author, so the per-story call is
     * affordable and correct.
     *
     * <p>Denied stories are dropped rather than throwing. One unreadable frame in a set must not fail the whole
     * read, and a story whose author blocked the viewer mid-session is the ordinary case rather than an error.
     */
    @Transactional(readOnly = true)
    public List<StoryEntity> visible(NexoraPrincipal viewer, List<StoryEntity> stories) {
        if (stories.isEmpty()) {
            return List.of();
        }
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        Instant now = clock.instant();

        Map<UUID, ContentLabel> labels =
                labelsFor(stories.stream().map(StoryEntity::getId).toList(), countryOf(viewer));

        List<StoryEntity> allowed = new ArrayList<>(stories.size());
        for (StoryEntity story : stories) {
            if (story.isDeleted()) {
                continue;
            }
            boolean isAuthor = viewerId != null && viewerId.equals(story.getAuthorId());
            if (!isAuthor && story.hasExpired(now)) {
                continue;
            }
            PrivacyDecision decision = privacy.canViewContent(viewer, story.getAuthorId(),
                    story.getAudience(), false, labels.get(story.getId()),
                    ErrorCode.STORY_NOT_FOUND);
            if (decision.isAllowed()) {
                allowed.add(story);
            }
        }
        return List.copyOf(allowed);
    }

    /**
     * Filters a highlight's stories to those this viewer may see <em>through the highlight</em>.
     *
     * <h2>Expiry is not applied, and that is the whole feature</h2>
     * A highlight exists to keep a story visible after its day. So the time stage {@link #visible} applies is
     * skipped here — and only here. Everything else is applied, at read time, every time:
     *
     * <ul>
     *   <li>deleted stories are dropped;</li>
     *   <li>the viewer must pass the <b>highlight's</b> audience <em>and</em> the <b>story's own</b> audience.
     *       The narrower wins: a close-friends story put in a public highlight stays close-friends. Widening an
     *       old story's audience is an explicit act, and adding it to a highlight is not that act;</li>
     *   <li>blocks, account state and safety labels, through the same port call as every other read.</li>
     * </ul>
     *
     * <p>The port decision for {@code (viewer, owner, audience, label)} does not depend on the story, so it is
     * memoised per distinct pair within this call. A profile row with a hundred items therefore costs a handful
     * of gate evaluations, not two hundred.
     *
     * @param ownerId the highlight's owner, who is also the author of every item (enforced on write)
     */
    @Transactional(readOnly = true)
    public List<StoryEntity> visibleInHighlight(NexoraPrincipal viewer, UUID ownerId,
                                                com.nexora.privacy.api.Audience highlightAudience,
                                                List<StoryEntity> stories) {
        if (stories.isEmpty()) {
            return List.of();
        }
        Map<UUID, ContentLabel> labels =
                labelsFor(stories.stream().map(StoryEntity::getId).toList(), countryOf(viewer));
        Map<String, Boolean> memo = new java.util.HashMap<>();

        List<StoryEntity> allowed = new ArrayList<>(stories.size());
        for (StoryEntity story : stories) {
            if (story.isDeleted() || !story.getAuthorId().equals(ownerId)) {
                continue;
            }
            ContentLabel label = labels.get(story.getId());
            if (gate(viewer, ownerId, highlightAudience, label, memo)
                    && gate(viewer, ownerId, story.getAudience(), label, memo)) {
                allowed.add(story);
            }
        }
        return List.copyOf(allowed);
    }

    /** Whether the viewer may see the owner's content at this audience; the highlight row's own gate. */
    @Transactional(readOnly = true)
    public boolean audienceAdmits(NexoraPrincipal viewer, UUID ownerId,
                                  com.nexora.privacy.api.Audience audience) {
        return privacy.canViewContent(viewer, ownerId, audience, false, null, ErrorCode.STORY_NOT_FOUND)
                .isAllowed();
    }

    private boolean gate(NexoraPrincipal viewer, UUID ownerId, com.nexora.privacy.api.Audience audience,
                         ContentLabel label, Map<String, Boolean> memo) {
        String key = audience.name() + '|' + label;
        return memo.computeIfAbsent(key, ignored -> privacy.canViewContent(viewer, ownerId, audience, false,
                label, ErrorCode.STORY_NOT_FOUND).isAllowed());
    }

    /**
     * Translates a moderation label into the shape the privacy port takes.
     *
     * <p>The translation exists so {@code privacy} does not import {@code moderation}, which would be a cycle.
     * Identical to {@code PostVisibility}'s, and duplicated rather than shared for a reason worth stating: sharing
     * it would need a class both modules import, and the natural home for that class is {@code privacy} — which is
     * the import being avoided.
     */
    public ContentLabel labelFor(UUID storyId) {
        return labelFor(storyId, null);
    }

    /**
     * As {@link #labelFor(UUID)}, resolving a geo restriction against this viewer's country.
     *
     * <p>A null country withholds any geo-restricted story — see {@code ContentSafety.Label.withheldIn} for why
     * the unknown case errs that way. The no-country overload above exists for callers with no reader in scope
     * and is deliberately the narrower, safer one.
     */
    public ContentLabel labelFor(UUID storyId, String viewerCountry) {
        return contentSafety.labelFor(ContentSafety.ContentType.STORY, storyId)
                .map(label -> translate(label, viewerCountry))
                .orElse(null);
    }

    /** Labels for a set of stories, in one query. Without this the label stage gets skipped on the tray. */
    @Transactional(readOnly = true)
    public Map<UUID, ContentLabel> labelsFor(Collection<UUID> storyIds) {
        return labelsFor(storyIds, null);
    }

    /** As {@link #labelsFor(Collection)}, resolving geo restrictions against this viewer's country. */
    @Transactional(readOnly = true)
    public Map<UUID, ContentLabel> labelsFor(Collection<UUID> storyIds, String viewerCountry) {
        if (storyIds == null || storyIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, ContentLabel> translated = new LinkedHashMap<>();
        contentSafety.labelsFor(ContentSafety.ContentType.STORY, storyIds)
                .forEach((storyId, label) -> translated.put(storyId, translate(label, viewerCountry)));
        return Map.copyOf(translated);
    }

    /** The viewer's declared country, off the principal. Null for an anonymous reader. */
    private static String countryOf(NexoraPrincipal viewer) {
        return viewer == null || viewer.isAnonymous() ? null : viewer.countryCode();
    }

    /**
     * Folds the geo restriction into {@code hidesContent}.
     *
     * <p>Not a fourth boolean on {@code ContentLabel}: from a reader's side a removal and a geo restriction are
     * the same experience, and a distinct flag would let a caller tell a reader in a restricted jurisdiction that
     * the story exists and is being withheld from them specifically.
     */
    private static ContentLabel translate(ContentSafety.Label label, String viewerCountry) {
        return new ContentLabel(
                label.withholdsFrom(viewerCountry), label.requiresAdult(), label.interstitial());
    }
}
