package com.nexora.posts.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * A post has been removed.
 *
 * <p>The counterpart {@link PostCreated} needed from the start and did not have. Without it,
 * {@code TimelineEntryRepository.deleteByPost} was written, indexed for, documented — and called by nothing,
 * so a deleted post left timeline rows behind until pruning happened to reach them. The visible effect was a
 * feed page one item short, because hydration drops the post; the invisible effect was every viewer's
 * timeline carrying rows for content that no longer exists.
 *
 * <p>Publishing an event rather than adding a scheduled scan is deliberate: a scan would be a second, slower
 * source of truth for something the delete path already knows exactly.
 *
 * <h2>Why {@code soft} is on the payload</h2>
 * A Nexora delete is a soft delete — the row survives so a successful appeal can restore something
 * ({@code MODERATION_SYSTEM.md} §7.1). A consumer purging a derived surface does not care, and one deciding
 * whether the content is recoverable does. Stating it means a future hard-delete path (retention expiry,
 * account erasure) can reuse this event with {@code soft = false} instead of needing a second type that half
 * the consumers would forget to handle.
 *
 * @param authorId who wrote it, so a consumer can scope its purge without loading the post — which it cannot
 *                 do anyway, because by the time this is drained the post is already gone from every live read
 * @param deletedBy the account that performed the deletion. Equal to {@code authorId} for a self-delete and
 *                  different for a moderation removal, which is the distinction an audit or an appeal needs
 */
public record PostDeleted(
        UUID eventId,
        UUID postId,
        UUID authorId,
        UUID deletedBy,
        boolean soft,
        Instant occurredAt
) implements DomainEvent {

    public static final String TYPE = "posts.PostDeleted";

    @Override
    public String eventType() {
        return TYPE;
    }

    @Override
    public UUID aggregateId() {
        return postId;
    }

    @Override
    public String aggregateType() {
        return "post";
    }

    /** Whoever deleted it, which for a self-delete is the author. */
    @Override
    public UUID actorId() {
        return deletedBy == null ? authorId : deletedBy;
    }
}
