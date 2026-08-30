package com.nexora.posts.api;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;

import java.util.UUID;

/**
 * The one write another module may perform on {@code posts}: publishing a companion post.
 *
 * <h2>Why this exists at all</h2>
 * {@code shortvideo_item.post_id} is in the schema with the comment "every short video is also a post, so one
 * composer, one moderation path, one reaction model. The immersive feed is a different SURFACE, not a different
 * content type." Honouring that means {@code shortvideo} has to be able to create a post — and the alternatives
 * are both worse:
 *
 * <ul>
 *   <li><b>Duplicate the machinery.</b> Give short videos their own reactions, their own comments, their own
 *       moderation target and their own feed entry. That is four subsystems reimplemented, and the second copy
 *       of a safety gate is the one that goes stale.</li>
 *   <li><b>Put short video inside {@code posts}.</b> The immersive feed has its own ranking, its own watch
 *       telemetry and its own tables, none of which {@code posts} should own. It would make the largest module
 *       in the codebase larger for a surface that is genuinely separable.</li>
 * </ul>
 *
 * <h2>Deliberately not a general post-creation port</h2>
 * There is no {@code publish(CreatePostCommand)} here, and there should not be. A general write port would let
 * any module publish anything as anybody, which puts the audience decision, the rate limit and the community
 * gate behind an interface whose callers are invisible from {@code posts}. This method takes the narrow shape a
 * companion post needs and nothing else: no community, no poll, no custom audience, no reply-scope choice.
 *
 * <p>Everything the general path enforces still applies — the rate limit, the media ownership check, the
 * audience ceiling, the {@code PostCreated} event — because this delegates to it rather than reimplementing it.
 */
public interface PostComposition {

    /**
     * Publishes the post that backs a short video.
     *
     * <p>Called inside the caller's transaction, so a video row that fails to save does not leave an orphan
     * post. The media asset is claimed by {@code posts} as part of the publish, which means the caller must
     * <b>not</b> also claim it — a second claim on an already-attached asset is silently dropped, so the
     * failure would be a video with no visible media rather than an error.
     *
     * @param author  the publishing account, whose rate limit and restrictions are applied
     * @param command the narrow companion-post shape
     * @return the new post id, to be stored on the video row
     * @throws com.nexora.platform.error.NexoraException the same codes the ordinary create path raises —
     *         {@code RATE_LIMITED}, {@code ACCOUNT_RESTRICTED}, {@code FORBIDDEN} for a foreign asset
     */
    UUID publishCompanion(NexoraPrincipal author, CompanionPost command);

    /**
     * Soft-deletes a companion post on its author's behalf.
     *
     * <p>Needed so deleting a short video does not leave a post nobody can reach. Refuses when the actor is not
     * the author, with the same {@code POST_NOT_FOUND} the ordinary delete uses — a module holding this port
     * still cannot delete somebody else's post.
     *
     * <p>Idempotent: deleting an already-deleted post is a no-op, because the caller's own delete is also
     * idempotent and the two must not disagree about whether a retry is an error.
     */
    void deleteCompanion(NexoraPrincipal author, UUID postId);

    /**
     * @param kind          which companion this is. Decides {@code posts_post.kind}, so it must be a value
     *                      {@code posts_post_kind_valid} permits
     * @param caption       the post body, plain text. May be null
     * @param audience      null means the author's default post audience
     * @param mediaAssetId  the asset to claim, or null. Claimed by {@code posts}, not by the caller
     * @param language      BCP-47-ish tag for the body, or null
     */
    record CompanionPost(
            Kind kind,
            String caption,
            Audience audience,
            UUID mediaAssetId,
            String language
    ) {
        /** The companion kinds that exist. Each maps to one {@code posts_post.kind} value. */
        public enum Kind {
            /** Backs a {@code shortvideo_item}. */
            SHORT_VIDEO
        }

        /** Never prints the caption. */
        @Override
        public String toString() {
            return "CompanionPost[kind=%s, audience=%s, media=%s]"
                    .formatted(kind, audience, mediaAssetId != null);
        }
    }
}
