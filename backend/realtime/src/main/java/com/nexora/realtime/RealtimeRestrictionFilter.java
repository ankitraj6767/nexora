package com.nexora.realtime;

import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.realtime.RealtimeNotice;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Withholds the two restrict-sensitive signals — read receipts and presence — from a subscriber the signal's owner
 * restricts, at the moment of delivery.
 *
 * <h2>Why at delivery and not only at subscription</h2>
 * Over HTTP a restricted account sees neither the restrictor's read receipts ({@code ConversationProjector
 * .visibleReaders}, and no receipt at all in a direct conversation) nor their online status
 * ({@code PresenceService.presenceOf} answers {@code hidden()}). The gateway reached the same answer only at
 * subscription time: {@link ChannelSubscriptionGuard} refuses a presence subscription through {@code presenceOf}, but
 * a subscription granted <em>before</em> the restriction kept receiving every transition, and a group conversation
 * channel forwarded {@code RECEIPT} notices to every member, the restricted one included. Both are closed here.
 *
 * <h2>Where the answer comes from</h2>
 * {@link SocialGraph#restricts}, the same port messaging's HTTP path reads. The gateway is a separate deployable but
 * shares the {@code nexora-api} classpath and component scan (see {@code NexoraRealtimeApplication}), so it asks the
 * owning module directly rather than through a second channel; there is no gateway-local copy of the graph to drift.
 *
 * <h2>Suppressed, not unsubscribed</h2>
 * The frame is dropped silently and the subscription is left in place. Closing or dropping it would be a difference
 * the restricted account could observe — restriction is invisible by design — and keeping it means an unrestrict
 * takes effect on the next transition with nothing for the client to redo. Suppression of a presence channel is
 * indistinguishable from the subject simply not changing state, which is what {@code hidden()} looks like over HTTP.
 *
 * <h2>Fails closed</h2>
 * If the graph cannot be read, the signal is withheld. Both are ephemeral hints whose loss is cosmetic; delivering
 * one the owner meant to withhold is not.
 */
@Component
public class RealtimeRestrictionFilter {

    private static final Logger log = LoggerFactory.getLogger(RealtimeRestrictionFilter.class);

    static final String RECEIPT = "RECEIPT";
    static final String PRESENCE = "PRESENCE";

    private final SocialGraph socialGraph;

    public RealtimeRestrictionFilter(SocialGraph socialGraph) {
        this.socialGraph = socialGraph;
    }

    /** Whether this notice type is one the filter may withhold. Anything else is never asked about. */
    boolean applies(RealtimeNotice notice) {
        return RECEIPT.equals(notice.type()) || PRESENCE.equals(notice.type());
    }

    /**
     * @param verdicts a per-notice memo keyed by viewer, so a viewer with several sockets on this pod costs one
     *                 lookup per notice rather than one per socket
     * @return true when the frame must not be sent to {@code viewerId}
     */
    boolean withholds(RealtimeNotice notice, UUID viewerId, Map<UUID, Boolean> verdicts) {
        if (!applies(notice) || viewerId == null) {
            return false;
        }
        Optional<UUID> owner = ownerOf(notice);
        if (owner.isEmpty()) {
            // A receipt or presence notice that does not say whose it is cannot be checked. Fail closed.
            return true;
        }
        if (owner.get().equals(viewerId)) {
            // One's own receipt echo is handled by the subscriber; one's own presence is always visible.
            return false;
        }
        return verdicts.computeIfAbsent(viewerId, viewer -> restricts(owner.get(), viewer));
    }

    /**
     * The account whose signal this is: the reader for a receipt (the notice's actor), the subject for presence
     * (the channel's id — {@code presence:<userId>} — rather than the actor field, so a malformed actor cannot
     * redirect the check to somebody else).
     */
    private static Optional<UUID> ownerOf(RealtimeNotice notice) {
        if (PRESENCE.equals(notice.type())) {
            return RealtimeChannel.parse(notice.channel())
                    .filter(channel -> channel.kind() == RealtimeChannel.Kind.PRESENCE)
                    .map(RealtimeChannel::id);
        }
        return Optional.ofNullable(notice.actorId());
    }

    private boolean restricts(UUID owner, UUID viewer) {
        try {
            return socialGraph.restricts(owner, viewer);
        } catch (RuntimeException e) {
            log.debug("Restriction check failed for a realtime signal; withholding it: {}", e.toString());
            return true;
        }
    }
}
