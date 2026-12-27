package com.nexora.realtime;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.messaging.api.MessageView;
import com.nexora.messaging.domain.MessageService;
import com.nexora.messaging.infrastructure.BlockRealtimeFanout;
import com.nexora.notifications.api.NotificationRealtimeRead;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.realtime.RealtimeNotice;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.listener.PatternTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Turns bus notices into frames, one subscriber at a time.
 *
 * <h2>Pattern subscription, not per-channel subscription</h2>
 * One {@code PSUBSCRIBE nexora:v1:ws:*} for the whole pod, rather than a {@code SUBSCRIBE} per channel added
 * and removed as clients come and go. The trade is deliberate: a pattern subscription means this pod receives
 * notices for channels nobody here is watching and discards them, which costs a little bandwidth and a map
 * lookup. Per-channel subscription would avoid that and would mean a Redis round trip on every {@code SUB} and
 * {@code UNSUB} — on the path a client walks when it opens a conversation, and with a genuinely awkward race:
 * the last unsubscriber for a channel must not remove the Redis subscription while another connection on the
 * same pod is subscribing to it. Discarding an unwanted notice has no such failure mode.
 *
 * <p>The lookup that makes this cheap is {@link ConnectionRegistry}'s channel index: an unwanted notice costs
 * one hash lookup returning empty.
 *
 * <h2>Delivery re-reads the message, per recipient</h2>
 * A {@code MSG} notice carries an id and no body — see {@link RealtimeNotice}. This class asks
 * {@link MessageService#one} once per subscribed connection, with that connection's own principal, so the
 * membership gate, the {@code joinedAt} lower bound, the hidden-for-me set and the unsend tombstone all apply
 * at the moment of delivery. A subscription that was legitimate an hour ago and is not any more delivers
 * nothing, which is the property that makes a long-lived subscription safe.
 *
 * <p>That is N reads for N connected participants. Acceptable, and the honest alternative — one read plus a
 * shared projection — would deliver one viewer's view of a message to everybody, which is wrong for exactly the
 * cases that matter. If it ever becomes a bottleneck the fix is to group connections by principal, not to
 * share a projection.
 */
@Component
public class RealtimeSubscriber implements MessageListener {

    private static final Logger log = LoggerFactory.getLogger(RealtimeSubscriber.class);

    private final ConnectionRegistry registry;
    private final Frames frames;
    private final MessageService messages;
    private final NotificationRealtimeRead notifications;
    private final ObjectMapper json;
    private final RealtimeRestrictionFilter restrictions;
    private final Counter received;
    private final Counter delivered;
    private final Counter suppressed;

    public RealtimeSubscriber(ConnectionRegistry registry,
                              Frames frames,
                              MessageService messages,
                              NotificationRealtimeRead notifications,
                              ObjectMapper json,
                              RealtimeRestrictionFilter restrictions,
                              MeterRegistry meters) {
        this.registry = registry;
        this.frames = frames;
        this.messages = messages;
        this.notifications = notifications;
        this.json = json;
        this.restrictions = restrictions;
        this.received = Counter.builder("nexora.realtime.notice.received").register(meters);
        this.delivered = Counter.builder("nexora.realtime.frame.outbound").register(meters);
        this.suppressed = Counter.builder("nexora.realtime.frame.suppressed")
                .description("Notices a subscriber was not entitled to receive at delivery time")
                .register(meters);
    }

    /**
     * The listener container.
     *
     * <p>Declared here rather than in {@code RealtimeConfiguration} so that the subscription and the code that
     * handles it cannot be wired to different patterns.
     */
    @org.springframework.context.annotation.Bean
    RedisMessageListenerContainer realtimeListenerContainer(RedisConnectionFactory connectionFactory) {
        RedisMessageListenerContainer container = new RedisMessageListenerContainer();
        container.setConnectionFactory(connectionFactory);
        container.addMessageListener(this, new PatternTopic(RealtimeBus.topicPattern()));
        return container;
    }

    @Override
    public void onMessage(Message message, byte[] pattern) {
        received.increment();

        RealtimeNotice notice;
        try {
            notice = json.readValue(new String(message.getBody(), StandardCharsets.UTF_8),
                    RealtimeNotice.class);
        } catch (Exception e) {
            // A notice this pod cannot read means a publisher on a different version. Logged once per notice
            // at warn, because it is a real incompatibility rather than a client error.
            log.warn("Unreadable realtime notice on {}: {}",
                    new String(message.getChannel(), StandardCharsets.UTF_8), e.toString());
            return;
        }

        Collection<RealtimeConnection> subscribers = registry.subscribers(notice.channel());
        if (subscribers.isEmpty()) {
            return;
        }

        // A control notice, never a frame: handled here, before the generic forward could relay it.
        if (BlockRealtimeFanout.NOTICE_TYPE.equals(notice.type())) {
            dropBlockedPresence(notice, subscribers);
            return;
        }

        // One restriction verdict per viewer per notice, shared across that viewer's sockets on this pod.
        Map<UUID, Boolean> restrictionVerdicts = new HashMap<>();
        Map<UUID, Optional<NotificationRealtimeRead.Receipt>> notificationReceipts = new HashMap<>();
        for (RealtimeConnection connection : subscribers) {
            try {
                deliver(connection, notice, restrictionVerdicts, notificationReceipts);
            } catch (RuntimeException e) {
                // One failing subscriber must not deny the notice to the rest.
                log.debug("Delivery to session {} failed: {}", connection.id(), e.toString());
            }
        }
    }

    /**
     * A block between {@code a} and {@code b}: removes the other party's connections from this presence channel.
     *
     * <p>The notice arrives on {@code presence:{a}} and on {@code presence:{b}} ({@code BlockRealtimeFanout}). On
     * each, the connections to drop are the ones belonging to whichever of the pair does <em>not</em> own the
     * channel — the owner's own sockets watching their own presence are untouched. Silent, like the stale-membership
     * drop in {@link #deliverMessage}: an unrequested {@code UNSUBBED} would tell the blocked person they had been
     * blocked. A resubscribe is refused by {@code ChannelSubscriptionGuard}, which is the actual control.
     *
     * <p>Package-private for {@code RealtimeBlockDropTest}.
     */
    void dropBlockedPresence(RealtimeNotice notice, Collection<RealtimeConnection> subscribers) {
        Optional<RealtimeChannel> channel = RealtimeChannel.parse(notice.channel());
        if (channel.isEmpty() || channel.get().kind() != RealtimeChannel.Kind.PRESENCE || notice.data() == null) {
            return;
        }
        UUID a = parseUuid(notice.data().get("a"));
        UUID b = parseUuid(notice.data().get("b"));
        UUID owner = channel.get().id();
        if (a == null || b == null || (!owner.equals(a) && !owner.equals(b))) {
            return;
        }
        UUID other = owner.equals(a) ? b : a;
        for (RealtimeConnection connection : java.util.List.copyOf(subscribers)) {
            NexoraPrincipal principal = connection.principal();
            if (principal != null && other.equals(principal.userId())) {
                connection.removeSubscription(notice.channel());
                registry.unsubscribe(notice.channel(), connection);
                suppressed.increment();
                log.debug("Dropped presence subscription {} for session {} after a block", notice.channel(),
                        connection.id());
            }
        }
    }

    private static UUID parseUuid(Object value) {
        if (value == null) {
            return null;
        }
        try {
            return UUID.fromString(value.toString());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private void deliver(RealtimeConnection connection, RealtimeNotice notice,
                         Map<UUID, Boolean> restrictionVerdicts,
                         Map<UUID, Optional<NotificationRealtimeRead.Receipt>> notificationReceipts) {
        NexoraPrincipal actor = connection.principal();
        if (actor == null || !connection.isOpen()) {
            return;
        }

        if ("NOTIFICATION".equals(notice.type())) {
            deliverNotification(connection, actor, notice, notificationReceipts);
            return;
        }
        if ("MSG".equals(notice.type())) {
            deliverMessage(connection, actor, notice);
            return;
        }

        /*
         * Everything else carries a viewer-independent payload, so it is forwarded as-is.
         *
         * The one filter applied is not echoing a signal back to whoever caused it: a client does not need to
         * be told that it is typing, and a read receipt for one's own read is noise. Note this is per
         * *account*, not per connection — so a person's second device does get their own PRESENCE and MSG
         * frames, which is what makes a conversation opened on a laptop stay in step with a phone. Only the
         * two ephemeral signals are suppressed, because for those the sender's own client already knows.
         */
        if (notice.actorId() != null && notice.actorId().equals(actor.userId())
                && ("TYPING".equals(notice.type()) || "RECEIPT".equals(notice.type()))) {
            return;
        }

        /*
         * Current reciprocal receipt and online authorization is rechecked once per viewer per notice.
         * A subscription may predate a revocation — see RealtimeRestrictionFilter.
         */
        if (restrictions.withholds(notice, actor, restrictionVerdicts)) {
            suppressed.increment();
            return;
        }

        Map<String,Object> payload=notice.data();
        if ("RECEIPT".equals(notice.type())) {
            var signal=RealtimeRestrictionFilter.receiptSignal(notice);
            if(signal.isEmpty()) return;
            payload=signal.get().payload();
        }
        connection.send(frames.data(notice.type(), notice.channel(), payload));
        delivered.increment();
    }

    private void deliverNotification(RealtimeConnection connection, NexoraPrincipal viewer, RealtimeNotice notice,
                                     Map<UUID, Optional<NotificationRealtimeRead.Receipt>> receipts) {
        Optional<RealtimeChannel> channel = RealtimeChannel.parse(notice.channel());
        // Old publishers put the subject in data.id. Accept that id, not the stale count/category.
        UUID id = notice.subjectId() != null ? notice.subjectId() : parseUuid(notice.data().get("id"));
        if (id == null || channel.isEmpty() || channel.get().kind() != RealtimeChannel.Kind.USER
                || !channel.get().id().equals(viewer.userId())
                || !viewer.hasPermission(Permission.NOTIFICATIONS_READ_OWN)) {
            suppressed.increment();
            return;
        }
        Optional<NotificationRealtimeRead.Receipt> projected = receipts.computeIfAbsent(viewer.userId(), owner -> {
            try { return notifications.receipt(owner, id); }
            catch (RuntimeException unavailable) { return Optional.empty(); }
        });
        if (projected.isEmpty()) {
            suppressed.increment();
            return;
        }
        NotificationRealtimeRead.Receipt receipt = projected.get();
        if (!id.equals(receipt.id())) {
            suppressed.increment();
            return;
        }
        Map<String, Object> data = new HashMap<>();
        data.put("id", receipt.id().toString());
        data.put("category", receipt.category());
        if (receipt.unreadCount() != null) data.put("unreadCount", receipt.unreadCount());
        connection.send(frames.data("NOTIFICATION", notice.channel(), data));
        delivered.increment();
    }

    private void deliverMessage(RealtimeConnection connection, NexoraPrincipal actor,
                                RealtimeNotice notice) {
        UUID messageId = notice.subjectId();
        Optional<RealtimeChannel> channel = RealtimeChannel.parse(notice.channel());
        if (messageId == null || channel.isEmpty()) {
            return;
        }

        /*
         * The permission is checked at delivery, not only at subscription. A role change that removes
         * messaging:message:read:member takes effect within the principal cache TTL on the next re-check, and
         * this is the rung that then stops delivery — without it, a live socket would keep receiving messages
         * a fresh HTTP request would be refused.
         */
        if (!actor.hasPermission(Permission.MESSAGING_MESSAGE_READ_MEMBER)) {
            suppressed.increment();
            return;
        }

        Optional<MessageView> view;
        try {
            view = messages.one(actor, channel.get().id(), messageId);
        } catch (NexoraException e) {
            // CONVERSATION_NOT_FOUND: this subscriber is no longer a member. The subscription is stale, so it
            // is dropped rather than left to fail on every subsequent message in a conversation they left.
            suppressed.increment();
            connection.removeSubscription(notice.channel());
            registry.unsubscribe(notice.channel(), connection);
            log.debug("Dropped stale subscription {} for session {}", notice.channel(), connection.id());
            return;
        }

        if (view.isEmpty()) {
            // Exists, but not for this viewer: sent before they joined, or hidden for them. Sending nothing is
            // the correct outcome and is not an error.
            suppressed.increment();
            return;
        }

        connection.send(frames.data("MSG", notice.channel(), view.get()));
        delivered.increment();
    }
}
