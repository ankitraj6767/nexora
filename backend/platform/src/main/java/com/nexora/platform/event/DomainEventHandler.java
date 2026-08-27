package com.nexora.platform.event;

import java.util.Set;

/**
 * A consumer of drained outbox events.
 *
 * <p>Implemented by a module that needs to react to something another module did, without the two
 * depending on each other. {@code feed} materialises timelines from {@code posts.PostCreated} and
 * {@code posts} has never heard of {@code feed} — which is the property that lets either become a
 * separate service later without touching the other.
 *
 * <h2>Handlers must be idempotent</h2>
 * The drain worker guarantees <b>at-least-once</b> delivery, not exactly-once. A handler that succeeds and
 * then loses the race to mark the row published will be called again with the same event. That is not an
 * edge case to be tolerated; it is the normal contract, and exactly-once is not available without
 * distributed transactions the design deliberately avoids.
 *
 * <p>In practice this means writing with {@code ON CONFLICT DO NOTHING} or an equivalent, keying on
 * {@link DomainEvent#eventId()} or on a natural key. A handler that appends unconditionally will produce
 * duplicates in production and will look correct in every test.
 *
 * <h2>Throwing is meaningful</h2>
 * A thrown exception increments the event's attempt counter and leaves it unpublished for retry. Throw for
 * a transient failure. Do <b>not</b> throw for a permanent one — a payload referring to a post that has
 * since been deleted is not retryable, and throwing turns it into a row that consumes retries forever
 * before landing in the exhausted set. Return normally for "nothing to do".
 */
public interface DomainEventHandler {

    /**
     * Event types this handler wants, as {@link DomainEvent#eventType()} values.
     *
     * <p>Declared rather than discovered from a generic parameter so that one handler can cover several
     * related events — a feed purge reacts identically to a delete, a block and a suspension — without
     * three classes that differ by one line.
     */
    Set<String> handles();

    /**
     * Reacts to one event.
     *
     * <p>Runs in its own transaction, separate from the row that marks the event published. The two are
     * deliberately not atomic: binding them would mean a slow handler holds a lock on the outbox row and a
     * failing handler rolls back the attempt counter, which is precisely the bug that made the auth
     * attempt-counter inert (see {@code AttemptLedger}).
     *
     * @param event   the outbox row, for {@code eventId} and correlation
     * @param payload the deserialised payload as a JSON tree, so a handler reads only the fields it needs
     *                and an additive schema change does not break it
     */
    void handle(OutboxEvent event, com.fasterxml.jackson.databind.JsonNode payload);

    /**
     * A name for logs and metrics. Defaults to the simple class name.
     */
    default String handlerName() {
        return getClass().getSimpleName();
    }
}
