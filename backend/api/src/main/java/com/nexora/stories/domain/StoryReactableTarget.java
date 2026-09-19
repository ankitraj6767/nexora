package com.nexora.stories.domain;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.reactions.api.ReactableTarget;
import com.nexora.reactions.api.ReactionTarget;
import com.nexora.stories.infrastructure.StoryRepository;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * Lets {@code reactions} resolve a story.
 *
 * <p>Registering this bean is what turns {@code PUT /api/v1/reactions/STORY/{id}} from a {@code 501} into a
 * working endpoint. {@code ReactionService} indexes resolvers by target type at construction and throws
 * {@code NOT_IMPLEMENTED} when the map misses, so no change to {@code reactions} was needed — which is the
 * whole point of the inverted dependency. The dependency runs {@code stories → reactions.api}.
 *
 * <h2>Expiry is a refusal, and it is the interesting one</h2>
 * {@link StoryVisibility#decide} is reused rather than re-implemented, so a story reaction is gated by exactly
 * the algorithm the read endpoints use: deleted, expired, then the shared audience/setting/label gate.
 *
 * <p>The consequence worth stating is that <b>an expired story cannot be reacted to</b>, and the refusal is
 * {@code STORY_EXPIRED} rather than {@code STORY_NOT_FOUND}. That is inherited deliberately. A story is watched
 * briefly and then gone, so the race between "the frame is on screen" and "the TTL passed" is not a corner case
 * here the way it would be for a post — it is the normal way a late tap arrives. A client that receives
 * {@code STORY_EXPIRED} can say so; one that receives a {@code 404} would reasonably retry.
 *
 * <p>The author exception rides along with it: {@code StoryVisibility} lets an author see their own expired
 * story, so an author can technically react to their own expired frame. Harmless, and not special-cased,
 * because {@code ReactionService} already suppresses the notification for a self-reaction and the alternative
 * is a second visibility rule that disagrees with the first.
 *
 * <h2>Why there is no equivalent class for short videos</h2>
 * Asked often enough to answer here as well as on {@code ReactionTarget.SHORT_VIDEO}: a short video is a
 * surface over a companion post, and {@code ShortVideoView} exposes {@code postId} precisely so that comments,
 * reactions, bookmarks and reports all go to the post. A {@code ShortVideoReactableTarget} would create a
 * second place a short video's reactions live, and because {@code ShortVideoProjector} reads both
 * {@code reactionCount} and {@code viewerReaction} off the post, the visible symptom would be a reaction that
 * returns {@code 200} and then renders as zero.
 */
@Component
public class StoryReactableTarget implements ReactableTarget {

    private final StoryRepository stories;
    private final StoryVisibility visibility;

    public StoryReactableTarget(StoryRepository stories, StoryVisibility visibility) {
        this.stories = stories;
        this.visibility = visibility;
    }

    @Override
    public ReactionTarget targetType() {
        return ReactionTarget.STORY;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Resolved> resolveForActor(NexoraPrincipal actor, UUID targetId) {
        // Anonymous readers are refused before the lookup. A story can be PUBLIC, so the visibility gate would
        // admit one — but a reaction needs an actor id to key the one-per-actor row on, and `state` and
        // `unreact` reach this method with a possibly-anonymous viewer.
        if (actor == null || actor.isAnonymous()) {
            return Optional.empty();
        }
        return stories.findById(targetId)
                .filter(story -> visibility.decide(actor, story).isAllowed())
                .map(story -> new Resolved(story.getId(), story.getAuthorId()));
    }

    @Override
    @Transactional
    public void adjustCounter(UUID targetId, int delta) {
        stories.adjustReactionCount(targetId, delta);
    }
}
