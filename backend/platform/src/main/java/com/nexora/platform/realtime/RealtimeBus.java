package com.nexora.platform.realtime;

/**
 * Publishes realtime notices to whichever gateway pods hold the interested sockets.
 *
 * <h2>Why a bus at all</h2>
 * A WebSocket is pinned to one pod, and the process that performs a write is almost never that pod: a
 * message sent over REST lands on an {@code api} pod, and its recipient's socket is on a
 * {@code realtime} pod. Without a bus the only alternatives are sticky routing (which makes a deploy
 * user-visible and a rebalance impossible) or every pod polling the database (which is a fan-out of reads
 * proportional to connections × poll rate). Redis pub/sub costs one publish per event and no polling at
 * all — {@code SYSTEM_ARCHITECTURE.md} §3, "so any pod can serve any subscriber and no sticky routing is
 * needed".
 *
 * <h2>Delivery is best-effort, and that is a design position rather than a shortcut</h2>
 * Redis pub/sub has no persistence and no acknowledgement: a notice published while a subscriber is
 * reconnecting is simply gone. That is acceptable here and nowhere else, because the durable record is
 * already in PostgreSQL and the documented client behaviour is to resume with {@code lastEventId} and pull
 * the gap over REST after a reconnect. What must never happen is a write failing because the bus is
 * unavailable, so every implementation swallows its own failures.
 *
 * <p>This is <b>not</b> a route for domain events. {@link com.nexora.platform.event.DomainEventPublisher}
 * remains the only way to tell another module something happened, precisely because it is durable. A notice
 * is a nudge to a screen.
 */
public interface RealtimeBus {

    /**
     * Publishes a notice. Never throws.
     *
     * <p>Returns silently when there are no subscribers, which is the normal case: most conversations have
     * nobody watching at any given moment.
     */
    void publish(RealtimeNotice notice);

    /** The Redis channel a notice travels on. Shared so publisher and subscriber cannot disagree. */
    static String topic(String channelName) {
        return "nexora:v1:ws:" + channelName;
    }

    /** The pattern a gateway would use to subscribe to everything. Present for diagnostics, not for delivery. */
    static String topicPattern() {
        return "nexora:v1:ws:*";
    }
}
