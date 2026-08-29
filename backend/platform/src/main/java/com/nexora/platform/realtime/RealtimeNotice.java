package com.nexora.platform.realtime;

import java.util.Map;
import java.util.UUID;

/**
 * What travels over the realtime bus.
 *
 * <p>Deliberately <b>not</b> the frame a client receives. A notice says "something happened on this
 * channel"; the gateway decides what each subscriber is allowed to see and builds the frame per session.
 *
 * <h2>A notice never carries a message body</h2>
 * The same rule {@link com.nexora.platform.event.DomainEvent} payloads follow, for the same reasons and one
 * more. Reasons shared with the outbox: a body is the most sensitive text the platform holds, and copies of
 * it in a broker outlive the message — which would break the promise unsend makes. The extra reason here is
 * correctness: a body captured at publish time is a body as it was <em>then</em>, delivered to whoever is
 * subscribed <em>now</em>. Between the two, the sender may have unsent it, the recipient may have left the
 * conversation, or the recipient may have hidden it for themselves. So {@code MSG} carries only
 * {@link #subjectId}, and the gateway re-reads the message through the ordinary membership-checked read path
 * for each subscriber. One database read per delivery, in exchange for a delivery that cannot show somebody
 * something they are no longer entitled to see.
 *
 * <p>{@link #data} exists for the notices whose whole payload is already non-sensitive and viewer-independent
 * — a receipt state, a typing user id, an unread count. Anything that needs a privacy decision goes through
 * {@link #subjectId} and a re-read instead.
 *
 * @param type      the outbound frame type this becomes: {@code MSG}, {@code RECEIPT}, {@code TYPING},
 *                  {@code PRESENCE} or {@code NOTIFICATION}
 * @param channel   the channel name, as {@link RealtimeChannel#name()} produces it
 * @param subjectId the thing that happened, when the gateway must re-read it. The message id for
 *                  {@code MSG}; null otherwise
 * @param actorId   who caused it, or null. Used to skip echoing a signal back to its own author — a client
 *                  does not need to be told that it is typing
 * @param data      viewer-independent payload, merged into the frame's {@code d} object. Never text a
 *                  privacy setting governs
 */
public record RealtimeNotice(
        String type,
        String channel,
        UUID subjectId,
        UUID actorId,
        Map<String, Object> data
) {

    public RealtimeNotice {
        data = data == null ? Map.of() : Map.copyOf(data);
    }

    /** A message was sent. The gateway re-reads it per subscriber; see the class comment. */
    public static RealtimeNotice message(RealtimeChannel channel, UUID messageId, UUID senderId) {
        return new RealtimeNotice("MSG", channel.name(), messageId, senderId, Map.of());
    }

    public static RealtimeNotice of(String type, RealtimeChannel channel, UUID actorId,
                                    Map<String, Object> data) {
        return new RealtimeNotice(type, channel.name(), null, actorId, data);
    }
}
