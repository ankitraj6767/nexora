package com.nexora.comments.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.util.Optional;
import java.util.UUID;

/**
 * What other modules may ask about a comment.
 *
 * <h2>Why this port had to exist before a comment could be reported</h2>
 * {@code ReportableTargetResolver} resolved {@code POST}, {@code PROFILE} and {@code MESSAGE}, and answered
 * every {@code COMMENT} report with the same {@code 404} as an unknown id. From a reporter's side that is a
 * report button that silently does nothing — which is worse than not offering one, because they believe they
 * have raised it and will not raise it again.
 *
 * <p>Resolution could not simply read {@code comments_comment}: {@code MODULE_BOUNDARIES.md} rule 1 forbids it,
 * and more importantly a comment's visibility is a <b>composite</b> of the post audience gate, each comment's own state, bidirectional blocks,
 * safety labels and the reader's ability to see every ancestor in the thread. Duplicating
 * that rule inside {@code moderation} would produce a second, drifting copy of it, and the direction it drifts
 * is towards being permissive.
 *
 * <h2>The gate is the point</h2>
 * A report on content the reporter cannot see is either a mistake or a probe. Without the gate, the report
 * endpoint becomes an existence oracle for comments on private posts — send a report for a guessed id, and a
 * receipt means it exists. So this resolves through the reporter's own view, and "absent", "deleted", "held",
 * "hidden", "on a post you cannot see" and "already removed by moderation", blocked authors and withheld ancestors are all a single indistinguishable
 * empty answer.
 */
public interface CommentAccess {

    /**
     * Resolves a comment the reader is entitled to see.
     *
     * @return empty when the comment is absent, deleted, invisible to this reader, on a post they cannot see,
     *         withheld by a safety label or has an unreadable ancestor — all indistinguishable to the caller, on purpose
     */
    Optional<CommentFacts> resolveForReader(NexoraPrincipal reader, UUID commentId);

    /**
     * The bare facts about a comment.
     *
     * <p>No body. {@code moderation} takes its own evidence snapshot when a case is opened, and handing the text
     * out here would give every future caller of this port a way to read comment content with no case behind it.
     *
     * @param postAuthorId who wrote the post the comment sits under. Carried because it is the fact a reviewer
     *                     needs to understand the interaction — a comment on your own post is a different
     *                     situation from a comment on a stranger's — and because the reporter being the post
     *                     author makes a harassment report first-person, which materially raises triage
     *                     priority
     * @param replyToAuthorId the visible author of the parent comment when this is a reply, otherwise null. Same
     *                        reasoning: a reply aimed at a specific person is the common shape of harassment in
     *                        a comment thread
     */
    record CommentFacts(
            UUID commentId,
            UUID postId,
            UUID authorId,
            UUID postAuthorId,
            UUID replyToAuthorId
    ) {
    }
}
