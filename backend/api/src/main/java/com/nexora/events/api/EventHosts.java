package com.nexora.events.api;

import java.util.List;
import java.util.UUID;

/**
 * Who runs an event: the host and its co-hosts.
 *
 * <p>One caller today: {@code posts} tells the people running an event that somebody wrote in its discussion
 * thread, and resolves that audience when the entry is written so a co-host removed before the drain is not told.
 *
 * <p>Ungated, and safely: it answers with ids of the people who manage the event, which is the audience of a
 * notification rather than something shown to a viewer. Its own port rather than a method on
 * {@link EventDiscussionAccess}, which is implemented by lambdas in tests and is viewer-gated; and rather than on
 * {@link EventAccess}, whose summary surface is for recommendation candidates.
 */
public interface EventHosts {

    /**
     * The host first, then co-hosts in the order they were added. Empty for an event that does not exist.
     *
     * <p>Includes a cancelled event's hosts: the thread stays open to them after a cancellation, and an entry
     * written there is exactly the kind they would want to hear about.
     */
    List<UUID> hostAndCohostIds(UUID eventId);
}
