package com.nexora.media.api;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * What other modules may do with media.
 *
 * <p>Three operations, and the narrowness is the point. {@code posts} needs to claim assets when a post is
 * published and to render them when a post is read; it must never learn a storage key, a bucket name or how
 * a variant is derived. Handing over {@code MediaAssetEntity} would let it grow a dependency on the
 * processing pipeline's internals, and the pipeline is the part most likely to change (an HLS ladder, a
 * different scanner, a CDN move).
 *
 * <h2>Attachment is a claim, not a copy</h2>
 * {@link #attach} records that the asset now belongs to a piece of content. It is called <b>inside the
 * caller's transaction</b>, so a post that fails to save does not leave assets claimed by nothing. That
 * ordering is also what takes the asset off the orphan reaper's list at exactly the right moment.
 */
public interface MediaAccess {

    /**
     * Claims assets for a piece of content.
     *
     * <p>Verifies, per asset, that it exists, is owned by {@code ownerId}, is not deleted, has a confirmed upload (processing or retryable worker failure is allowed),
     * is not rejected, and is not attached to another target. An exact target type/id retry is allowed. Anything failing those checks is <b>omitted</b> rather than throwing,
     * because the common cause is a client retrying a publish with a stale asset id and failing the whole
     * post over one bad id would lose the text the user wrote.
     *
     * <p>The one exception is ownership: attaching another account's asset is not a stale-id mistake, it is
     * an attempt to attribute somebody else's photo, and it throws.
     *
     * @param requestedIds asset ids in the order the author arranged them
     * @return the ids actually attached, in the requested order, capped at the configured per-post maximum
     * @throws com.nexora.platform.error.NexoraException {@code FORBIDDEN} if an asset belongs to another
     *         account
     */
    List<UUID> attach(UUID ownerId, AttachmentTarget target, UUID targetId,
                      List<UUID> requestedIds);

    /**
     * Claims exactly one existing own READY GIF for a new comment inside its transaction.
     * Missing, foreign, non-GIF, non-ready, deleted or already claimed assets all return false.
     * A real sanitized GIF original rendition must exist; historical flattened GIF assets do not qualify.
     * This is not a generic attachment or an idempotent creation receipt.
     */
    boolean claimReadyCommentGif(UUID ownerId, UUID commentId, UUID assetId);

    /**
     * An exact comment-to-asset relationship obtained from an already authorized current comment.
     * This is an internal reference only: neither owner nor target is inferred from an asset id.
     */
    record CommentGifRef(UUID commentId, UUID ownerId, UUID assetId) {
        public CommentGifRef {
            java.util.Objects.requireNonNull(commentId);
            java.util.Objects.requireNonNull(ownerId);
            java.util.Objects.requireNonNull(assetId);
        }
    }

    /**
     * Renders only READY GIFs with the exact current owner and COMMENT attachment target.
     * The caller must first authorize the comment and respect any collapsed-content choice.
     * The result is keyed by comment id; missing or mismatched references are absent, with no URL minted.
     */
    Map<UUID, MediaView> renderReadyCommentGifs(Collection<CommentGifRef> references);

    /** Releases the exact prior comment GIF on comment deletion, never another attachment. */
    void releaseCommentGif(UUID ownerId, UUID commentId, UUID assetId);

    /** Releases assets from a target, so a deleted post's media becomes reapable. */
    void detachAll(AttachmentTarget target, UUID targetId);

    /**
     * Releases specific assets, whichever target of this type they are attached to.
     *
     * <p>For content that references assets it does not own the attachment of — a forwarded message points at the
     * original message's assets. When the last message showing an asset is unsent, the asset is still attached to
     * the original, which may itself have been unsent long ago; releasing by target id would never reach it and the
     * reaper would never collect it. Assets attached to a different target type are left alone.
     */
    void detachAssets(AttachmentTarget target, java.util.Collection<UUID> assetIds);

    /**
     * Renders assets for a viewer, in one query per page rather than one per asset.
     *
     * <p>The caller has already decided the viewer may see the surrounding content; this method mints signed
     * URLs on that basis and performs no gate of its own. Calling it for a viewer who should not see the
     * content is the caller's bug, and the short URL TTL is what bounds its consequences.
     *
     * @return views keyed by asset id. Missing keys mean the asset was deleted between the content being
     *         read and this call, which is normal and must render as an absent image rather than an error
     */
    Map<UUID, MediaView> renderAll(Collection<UUID> assetIds);

    /**
     * The kind ({@code IMAGE}, {@code VIDEO}, …) of each live asset, without minting any URLs. For content that
     * derives its own kind from what was attached — a post with one video is a video post.
     */
    default Map<UUID, String> kindsOf(Collection<UUID> assetIds) {
        Map<UUID, String> kinds = new java.util.HashMap<>();
        renderAll(assetIds).forEach((id, view) -> kinds.put(id, view.kind()));
        return kinds;
    }

    /**
     * The processing status ({@code PENDING}, {@code UPLOADED}, {@code PROCESSING}, {@code READY}, {@code FAILED},
     * {@code REJECTED}) of each live asset, without minting URLs. For content that must not go live before its
     * media can be shown — a scheduled post publishing while its video is still transcoding.
     */
    default Map<UUID, String> statusesOf(Collection<UUID> assetIds) {
        Map<UUID, String> statuses = new java.util.HashMap<>();
        renderAll(assetIds).forEach((id, view) -> statuses.put(id, view.status()));
        return statuses;
    }

    /** Where an asset can be attached. Mirrors the values the schema's check constraint permits. */
    enum AttachmentTarget {
        POST, COMMENT, MESSAGE, STORY, PROFILE_AVATAR, PROFILE_COVER, PAGE_AVATAR, COMMUNITY_BANNER
    }
}
