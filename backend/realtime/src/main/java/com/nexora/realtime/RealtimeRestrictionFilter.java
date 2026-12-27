package com.nexora.realtime;

import com.nexora.messaging.domain.PresenceService;
import com.nexora.messaging.domain.ReceiptService;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.realtime.RealtimeNotice;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Current per-notice authorization for read receipts and presence. Receipts require an exact
 * current visible durable read row and reciprocal privacy; presence uses the same primary online
 * decision as HTTP query and subscription. Both are rechecked per viewer, not per socket.
 * Suppression is silent and leaves the subscription intact; a later allowed transition can resume.
 * A failed authorization lookup withholds the ephemeral signal.
 */
@Component
public class RealtimeRestrictionFilter {

    private static final Logger log = LoggerFactory.getLogger(RealtimeRestrictionFilter.class);

    static final String RECEIPT = "RECEIPT";
    static final String PRESENCE = "PRESENCE";

    private final PresenceService presence;
    private final ReceiptService receipts;

    public RealtimeRestrictionFilter(PresenceService presence, ReceiptService receipts) {
        this.presence = presence;
        this.receipts = receipts;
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
        if (RECEIPT.equals(notice.type())) {
            var receipt=receiptSignal(notice);
            if(receipt.isEmpty()) return true;
            var signal=receipt.get();
            return verdicts.computeIfAbsent(viewer.userId(),ignored->{
                try {
                    return !receipts.canSeeRealtimeReceipt(viewer,signal.conversationId(),signal.messageId(),signal.readerId());
                } catch(RuntimeException unavailable) {
                    log.debug("Current realtime receipt authorization failed; withholding: {}", unavailable.toString());
                    return true;
                }
            });
        }
        var owner=RealtimeChannel.parse(notice.channel())
                .filter(channel->channel.kind()==RealtimeChannel.Kind.PRESENCE).map(RealtimeChannel::id);
        if(owner.isEmpty()) return true;
        if(owner.get().equals(viewer.userId())) return false;
        return verdicts.computeIfAbsent(viewer.userId(),ignored->{
            try {
                return !presence.canSeeOnline(viewer,owner.get());
            } catch(RuntimeException unavailable) {
                log.debug("Current realtime presence authorization failed; withholding: {}", unavailable.toString());
                return true;
            }
        });
    }

    /** Accept only the existing exact READ bus shape; no unproved actor, channel or additional fields. */
    static Optional<ReceiptSignal> receiptSignal(RealtimeNotice notice) {
        var conversation=RealtimeChannel.parse(notice.channel()).filter(c->c.kind()==RealtimeChannel.Kind.CONVERSATION);
        var data=notice.data();
        if(conversation.isEmpty() || notice.actorId()==null || notice.subjectId()!=null
                || !data.keySet().equals(Set.of("messageId","userId","state"))
                || !(data.get("messageId") instanceof String message)
                || !(data.get("userId") instanceof String reader)
                || !"READ".equals(data.get("state"))) return Optional.empty();
        try {
            UUID messageId=UUID.fromString(message),readerId=UUID.fromString(reader);
            if(message.length()!=36 || reader.length()!=36
                    || !messageId.toString().equalsIgnoreCase(message) || !readerId.toString().equalsIgnoreCase(reader)
                    || !readerId.equals(notice.actorId())) return Optional.empty();
            return Optional.of(new ReceiptSignal(conversation.get().id(),messageId,readerId));
        } catch(IllegalArgumentException malformed) {
            return Optional.empty();
        }
    }

    record ReceiptSignal(UUID conversationId, UUID messageId, UUID readerId) {
        Map<String,Object> payload() {
            return Map.of("messageId",messageId.toString(),"userId",readerId.toString(),"state","READ");
        }
    }
}
