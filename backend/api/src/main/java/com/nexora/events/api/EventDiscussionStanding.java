package com.nexora.events.api;

/**
 * A viewer's standing in one event's discussion thread, ordered from least to most.
 *
 * <h2>The rule</h2>
 * <ul>
 *   <li><b>{@link #HIDDEN}</b> — the event is absent, or this viewer may not see it (audience, invite list,
 *       community container, or a block between them and the host). The thread does not exist for them.</li>
 *   <li><b>{@link #READ}</b> — anybody who can see the event, including a signed-out reader of a public one. Also
 *       everybody except the hosts once the event is cancelled: the thread stays readable, because that is where
 *       the people who were going find out what happened, but it stops taking new entries.</li>
 *   <li><b>{@link #POST}</b> — somebody with a stake in the event: invited, or answered {@code GOING} or
 *       {@code INTERESTED}. A {@code NOT_GOING} answer does not qualify; a declined guest is not part of the
 *       conversation about who is bringing what.</li>
 *   <li><b>{@link #MANAGE}</b> — the host or a co-host. May post, including after cancelling, and may remove
 *       anybody's entry.</li>
 * </ul>
 */
public enum EventDiscussionStanding {

    HIDDEN,
    READ,
    POST,
    MANAGE;

    public boolean canRead() {
        return this != HIDDEN;
    }

    public boolean canPost() {
        return this == POST || this == MANAGE;
    }

    public boolean canManage() {
        return this == MANAGE;
    }
}
