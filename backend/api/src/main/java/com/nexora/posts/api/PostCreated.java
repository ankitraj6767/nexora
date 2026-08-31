package com.nexora.posts.api;

import com.nexora.platform.event.DomainEvent;
import com.nexora.privacy.api.Audience;

import java.time.Instant;
import java.util.UUID;

/**
 * A post has been published.
 *
 * <p>The event {@code feed} materialises timelines from, and the reason {@code posts} has never heard of
 * {@code feed}. Either module could become a separate service without the other changing.
 *
 * <h2>Why the audience is in the payload but the body is not</h2>
 * Fan-out needs to know how wide to go, and the audience is immutable in the sense that matters: an author
 * can change it later, and when they do a separate event says so. Carrying it means fan-out does not have to
 * load the post at all for the common case.
 *
 * <p>The body is absent on purpose. {@link DomainEvent} forbids mutable projections in payloads, and a body
 * is both mutable (edit window) and the most likely place for user content to leak into outbox rows,
 * dead-letter tables and logs. A consumer that needs the text loads the post by id and re-authorizes, which
 * is also what makes replaying this event safe after an edit or a delete.
 *
 * @param eventId          assigned by the publisher
 * @param postId           the aggregate
 * @param authorId         who wrote it
 * @param audience         compose-time audience, so fan-out can skip work for a private post
 * @param mentionedUserIds accounts named in <b>resolved</b> mentions, excluding the author. Ids, so this stays
 *                         within the payload rules — a user id is an identifier, not PII, and the alternative
 *                         (the consumer re-parsing the body) would make notification delivery depend on the
 *                         body still saying what it said at publish time
 * @param createdAt        the post's own timestamp, which is the feed sort key — not {@code occurredAt}, so a
 *                         delayed drain does not reorder somebody's timeline
 * @param occurredAt       when the event was raised
 * @param communityId      the community this post was written into, or null for an ordinary post.
 *                         <p>In the payload for the same reason the audience is: fan-out needs it to decide who
 *                         to materialise the post for, and carrying it means the fan-out handler does not have
 *                         to load the post — which on the drain path would mean {@code feed} reaching back into
 *                         {@code posts} for every event. It also satisfies the payload rules cleanly, because
 *                         {@code community_id} is {@code updatable = false}: a post cannot move between
 *                         communities, so this is not a mutable projection.
 *                         <p>Note that a post held for a community's approval raises <b>no</b> event at all —
 *                         it is not published yet, so there is nothing to fan out or index. The approval raises
 *                         one instead.
 * @param authorPageId     the page this post was published as, or null for a post by an account.
 *                         <p>Here for the same reason {@code communityId} is: fan-out needs it to decide
 *                         <em>whose</em> followers receive the post, and a page post goes to the page's
 *                         followers rather than to the operator's. Carrying it means {@code feed} does not have
 *                         to load the post to find out, which on the drain path would be a reach back into
 *                         {@code posts} for every event.
 *                         <p>Satisfies the payload rules for the same reason too: {@code author_page_id} is
 *                         {@code updatable = false}, so a post cannot change which page published it and this
 *                         is not a mutable projection.
 *                         <p>{@code authorId} is still the account that pressed publish, and consumers that act
 *                         on a person — notifications, moderation — must keep using it. A page cannot receive a
 *                         notification or answer for a post.
 */
public record PostCreated(
        UUID eventId,
        UUID postId,
        UUID authorId,
        Audience audience,
        java.util.List<UUID> mentionedUserIds,
        UUID communityId,
        UUID authorPageId,
        Instant createdAt,
        Instant occurredAt
) implements DomainEvent {

    public static final String TYPE = "posts.PostCreated";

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

    @Override
    public UUID actorId() {
        return authorId;
    }
}
