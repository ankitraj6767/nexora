package com.nexora.profiles.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.util.Collection;
import java.util.Map;
import java.util.UUID;

/**
 * The batch "turn user ids into renderable rows" port.
 *
 * <h2>Why this exists as a port and not just as a controller method</h2>
 * {@code GET /profiles/summaries} already served the clients. What it did not serve was the <em>server</em>:
 * every module that renders a list of people — a story tray, an event's attendees, a page's roster, a
 * recommendation card — holds bare user ids by design, because {@code socialgraph} and the rest return ids
 * rather than depending on {@code profiles}. Without a port, each of those modules had two options: reach
 * into {@code profiles.domain} (which {@code ModuleBoundaryArchTest} rule 1 forbids) or render an avatar-less
 * row. Both were being chosen in different places.
 *
 * <p>So this is the same batch read the controller already performs, published where other modules can reach
 * it. The implementation is {@code ProfileService}, unchanged in behaviour.
 *
 * <h2>Gated, and the gaps are the answer</h2>
 * An id the viewer may not see is <b>absent from the result map</b>, never present with nulls. That is the
 * same rule {@link ProfileSummary} documents and it is load-bearing: a placeholder entry would confirm that
 * the id names a real account, which for a blocked or private account is exactly the disclosure the profile
 * gate exists to prevent.
 *
 * <p>Callers must therefore treat a missing key as "not available to you" and must not assume the result is
 * the same size as the input. Every consumer in the codebase drops such a row rather than rendering it
 * nameless, which is the right choice for a second reason: a row nobody can open is a row nobody can act on.
 */
public interface ProfileSummaries {

    /**
     * Resolves ids to summaries, keyed by user id.
     *
     * <p>A map rather than a list because every caller immediately builds one — the ids came from its own
     * query and it needs to look them up by id, not walk them in an order this method does not define.
     *
     * @param viewer  the caller, possibly anonymous. Anonymous callers see only accounts whose profile
     *                visibility admits them, which is the same rule the profile endpoint applies
     * @param userIds deduplicated internally; a caller assembling ids from a tray legitimately repeats them
     * @return one entry per <em>visible</em> id. Never null, possibly empty, possibly shorter than the input
     */
    Map<UUID, ProfileSummary> summariesOf(NexoraPrincipal viewer, Collection<UUID> userIds);
}
