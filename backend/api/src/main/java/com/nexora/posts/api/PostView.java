package com.nexora.posts.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A post as one particular viewer is allowed to see it.
 *
 * @param body       plain text. Clients render it as text and apply {@code entities} as overlays; there is
 *                   no markup here and a client that inserts any is introducing an XSS bug of its own
 * @param entities   mention, hashtag and link spans as <b>code-point</b> offsets into {@code body}. A
 *                   client using UTF-16 offsets directly will mis-highlight any body containing emoji or
 *                   Devanagari, so the offsets are documented as code points at every layer
 * @param editedAt   non-null when the post has been edited. Clients must surface this: a silent edit is a
 *                   way to change what a widely-shared post said after the fact
 * @param canReply   whether this viewer may reply, computed from the author's reply settings rather than
 *                   guessed, so a disabled control is never shown where the action would fail
 * @param viewerReaction the viewer's own reaction key, or null
 * @param viewerBookmarked whether <em>this viewer</em> has saved the post. Always false for an anonymous
 *                   reader. There is deliberately no count beside it: a bookmark is private, and a
 *                   "42 people saved this" number would undo that by aggregation — which is the whole reason
 *                   saving is a separate action from reacting
 * @param media      attached media in the author's chosen order, carrying short-lived signed URLs. An asset
 *                   still processing appears here with a non-{@code READY} status and no renditions, because a
 *                   client showing "processing" is honest and one omitting the slot makes the post appear to
 *                   have lost an image
 */
public record PostView(
        UUID id,
        UUID authorId,
        String authorHandle,
        String authorDisplayName,
        String kind,
        String body,
        String audience,
        String replySettings,
        boolean allowReshare,
        List<EntitySpan> entities,
        List<com.nexora.media.api.MediaView> media,
        String locationName,
        String feeling,
        String language,
        int reactionCount,
        int commentCount,
        int shareCount,
        String viewerReaction,
        boolean viewerBookmarked,
        boolean canReply,
        boolean isOwn,
        Instant editedAt,
        Instant createdAt
) {

    /**
     * One span inside the body.
     *
     * @param kind        {@code MENTION} | {@code HASHTAG} | {@code LINK} | {@code CASHTAG}
     * @param start       inclusive code-point offset
     * @param end         exclusive code-point offset
     * @param targetUserId for a resolved mention; null when unresolved
     * @param resolved    false for a mention that did not resolve or was declined by the target's privacy
     *                    settings. Clients must render an unresolved mention as plain text, not as a link
     */
    public record EntitySpan(
            String kind,
            int start,
            int end,
            UUID targetUserId,
            String hashtag,
            String url,
            boolean resolved
    ) {
    }
}
