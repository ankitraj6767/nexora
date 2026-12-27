package com.nexora.realtime;

import com.nexora.messaging.domain.PresenceService;
import com.nexora.platform.security.NexoraPrincipal;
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
 * Current per-notice authorization for read receipts and presence. Receipts retain the existing
 * restriction rule. Presence uses the same primary, reciprocal online decision as the HTTP query
 * and subscription guard, including current block/restrict and both accounts' privacy settings.
 * Suppression is silent and leaves the subscription intact; a later allowed transition can resume.
 * A failed authorization lookup withholds the ephemeral signal.
 */
@Component
public class RealtimeRestrictionFilter {

    private static final Logger log = LoggerFactory.getLogger(RealtimeRestrictionFilter.class);

    static final String RECEIPT = "RECEIPT";
    static final String PRESENCE = "PRESENCE";

    private final SocialGraph socialGraph;
    private final PresenceService presence;

    public RealtimeRestrictionFilter(SocialGraph socialGraph, PresenceService presence) {
        this.socialGraph = socialGraph;
        this.presence = presence;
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
    boolean withholds(RealtimeNotice notice, NexoraPrincipal viewer, Map<UUID, Boolean> verdicts) {
        if (!applies(notice)) return false;
        if (viewer == null || viewer.isAnonymous()) return true;
        Optional<UUID> owner = ownerOf(notice);
        if (owner.isEmpty()) return true;
        if (owner.get().equals(viewer.userId())) {
            // Own receipt echo is handled by the subscriber; one's own presence remains visible.
            return false;
        }
        return verdicts.computeIfAbsent(viewer.userId(), ignored -> withholdCurrent(notice, owner.get(), viewer));
    }

    private boolean withholdCurrent(RealtimeNotice notice, UUID owner, NexoraPrincipal viewer) {
        try {
            return PRESENCE.equals(notice.type()) ? !presence.canSeeOnline(viewer, owner)
                    : socialGraph.restricts(owner, viewer.userId());
        } catch (RuntimeException e) {
            log.debug("Current realtime signal authorization failed; withholding: {}", e.toString());
            return true;
        }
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

}
