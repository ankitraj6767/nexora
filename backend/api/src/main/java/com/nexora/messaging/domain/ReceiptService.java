package com.nexora.messaging.domain;

import com.nexora.messaging.api.MessagingEvents;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.HiddenMessageStore;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.ReceiptStore;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.UUID;

/**
 * Read and delivery receipts.
 *
 * <h2>Marking read always updates the read marker, even with receipts off</h2>
 * A subtlety worth stating because getting it wrong is tempting. {@code READ_RECEIPTS} governs whether
 * <em>other people</em> learn that you read something. It does not govern your own unread badge, which is your
 * state and nobody else's. So this service always advances {@code messaging_participant.last_read_at} and only
 * conditionally writes the per-message {@code messaging_receipt} rows.
 *
 * <p>Conflating them would mean a user who turns receipts off can never clear their unread badge — a bug that
 * would look like the setting broke their inbox, and one that would push people to leave receipts on for reasons
 * that have nothing to do with what the setting is for.
 */
@Service
public class ReceiptService {

    private static final Logger log = LoggerFactory.getLogger(ReceiptService.class);

    private final ReceiptStore receipts;
    private final HiddenMessageStore hidden;
    private final ParticipantRepository participants;
    private final MessageRepository messages;
    private final ConversationMembership membership;
    private final PrivacyDecisionService privacy;
    private final Clock clock;
    /** Restrictions: a reader who restricts the other side of a direct conversation shares no receipt with them. */
    private final com.nexora.socialgraph.api.SocialGraph socialGraph;
    private final DomainEventPublisher events;
    /** The global unread badge cache; null means uncached (legacy constructor). */
    private final com.nexora.platform.cache.CachePort cache;

    public ReceiptService(ReceiptStore receipts,
                          ParticipantRepository participants,
                          MessageRepository messages,
                          ConversationMembership membership,
                          PrivacyDecisionService privacy,
                          Clock clock,
                          com.nexora.socialgraph.api.SocialGraph socialGraph,
                          DomainEventPublisher events,
                          HiddenMessageStore hidden) {
        this(receipts, participants, messages, membership, privacy, clock, socialGraph, events, hidden, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ReceiptService(ReceiptStore receipts,
                          ParticipantRepository participants,
                          MessageRepository messages,
                          ConversationMembership membership,
                          PrivacyDecisionService privacy,
                          Clock clock,
                          com.nexora.socialgraph.api.SocialGraph socialGraph,
                          DomainEventPublisher events,
                          HiddenMessageStore hidden,
                          com.nexora.platform.cache.CachePort cache) {
        this.cache = cache;
        this.socialGraph = socialGraph;
        this.events = events;
        this.receipts = receipts;
        this.hidden = hidden;
        this.participants = participants;
        this.messages = messages;
        this.membership = membership;
        this.privacy = privacy;
        this.clock = clock;
    }

    /**
     * Marks a conversation read up to and including a message.
     *
     * <p>One statement for the whole page rather than a receipt insert per message — opening a conversation would
     * otherwise be fifty round trips on the surface users touch most.
     *
     * @param throughMessageId the newest message the caller has seen. Must be in this conversation
     * @return how many receipts were written or upgraded; zero when the caller has receipts off
     * @throws NexoraException {@code CONVERSATION_NOT_FOUND} for a non-member, {@code MESSAGE_NOT_FOUND} for a
     *         message outside this conversation
     */
    @Transactional
    public int markRead(NexoraPrincipal actor, UUID conversationId, UUID throughMessageId) {
        ConversationMembership.Resolved resolved = membership.requireWithConversationForUpdate(actor, conversationId);
        ParticipantEntity self = resolved.participant();

        MessageEntity through = visibleMessage(actor, conversationId, throughMessageId, self);

        Instant readAt = clock.instant();

        // Always advance the caller's own marker. See the class comment: this is their state, not a disclosure.
        self.markRead(through.getId(), readAt);
        participants.save(self);
        // The marker moved, so the caller's badge may have dropped. Quiet: the TTL bounds a lost eviction, and a
        // Redis blip must not turn opening a conversation into an error. REST and the realtime gateway both land here.
        com.nexora.platform.cache.UnreadCounts.evictQuietly(cache,
                com.nexora.platform.cache.UnreadCounts.CONVERSATIONS, java.util.List.of(actor.userId()));

        boolean sharesReceipts = privacy.settingsOf(actor.userId())
                .flag(PrivacySetting.READ_RECEIPTS);
        if (!sharesReceipts) {
            log.debug("Read marker advanced for {} without receipts: setting is off", actor.userId());
            return 0;
        }

        // A direct pair with a current block in either direction shares no read state; a reader also shares no
        // receipt with someone they restrict. The private marker above still advances. In a group the receipt is
        // written for other members and the current block/restriction is applied by the read-time projector.
        if (resolved.conversation().isDirect()) {
            boolean withholdFromOther = participants.findActiveMembers(conversationId).stream()
                    .map(ParticipantEntity::getUserId)
                    .filter(id -> !id.equals(actor.userId()))
                    .anyMatch(other -> socialGraph.blockedEitherWay(actor.userId(), other)
                            || socialGraph.restricts(actor.userId(), other));
            if (withholdFromOther) {
                log.debug("Read marker advanced for {} without sharing a direct receipt",
                        actor.userId());
                return 0;
            }
        }

        // Bounded by the message's timestamp rather than by `now`, so a client reporting an older message does not
        // mark everything newer as read too.
        int written = receipts.markReadThrough(conversationId, actor.userId(), self.getJoinedAt(), through.getCreatedAt());

        // Only when something was actually shared: both early returns above publish nothing, because the event is
        // a durable record of the disclosure they withhold. A re-read of an already-read page writes nothing and
        // is not an event either.
        if (written > 0) {
            events.publish(new MessagingEvents.MessageRead(
                    null, through.getId(), conversationId, actor.userId(), written,
                    resolved.conversation().isGroup(), readAt, readAt));
        }
        return written;
    }

    /**
     * Current primary authorization for one exact queued live read signal.
     * A valid historical receipt may remain after the reader leaves, but a stale live subscription
     * or a departed reader cannot deliver a new frame. The reader's private hide after a valid read
     * does not retrospectively revoke the stored receipt.
     */
    @Transactional
    public boolean canSeeRealtimeReceipt(NexoraPrincipal viewer, UUID conversationId, UUID messageId,
                                         UUID readerId) {
        if (viewer == null || viewer.isAnonymous() || conversationId == null || messageId == null
                || readerId == null || readerId.equals(viewer.userId())) return false;
        UUID viewerId=viewer.userId();
        if (!receipts.hasCurrentVisibleRead(conversationId,messageId,readerId,viewerId)) return false;
        var settings=privacy.settingsOf(java.util.Set.of(viewerId,readerId));
        var viewerSettings=settings.get(viewerId);
        var readerSettings=settings.get(readerId);
        return viewerSettings!=null && readerSettings!=null
                && viewerSettings.flag(PrivacySetting.READ_RECEIPTS)
                && readerSettings.flag(PrivacySetting.READ_RECEIPTS)
                && !socialGraph.blockedEitherWay(viewerId,readerId)
                && !socialGraph.restricts(readerId,viewerId);
    }

    /** Same retained membership floor and exact self-hidden predicate as current message history. */
    private MessageEntity visibleMessage(NexoraPrincipal actor, UUID conversationId, UUID messageId,
                                         ParticipantEntity self) {
        MessageEntity message = messages.findInConversation(conversationId, messageId)
                .filter(candidate -> self.getJoinedAt() != null && candidate.getCreatedAt() != null
                        && !candidate.getCreatedAt().isBefore(self.getJoinedAt()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND));
        var key = new HiddenMessageStore.MessageKey(conversationId, messageId);
        if (!hidden.hiddenAmong(actor.userId(), java.util.List.of(key)).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND);
        }
        return message;
    }

    /**
     * Records that a message reached the caller's device.
     *
     * <p>Separate from read, and not gated by {@code READ_RECEIPTS}: delivery is not surfaced per message to other
     * participants today, and the row exists so that a future "sent / delivered / read" ladder has the data. If it
     * is ever surfaced, it must go through the same reciprocal filter the read state does — noted here because
     * that is the mistake somebody will make.
     */
    @Transactional
    public void markDelivered(NexoraPrincipal actor, UUID conversationId, UUID messageId) {
        ParticipantEntity self = membership.requireWithConversationForUpdate(actor, conversationId).participant();
        visibleMessage(actor, conversationId, messageId, self);
        Instant now = clock.instant();
        int recorded = receipts.record(conversationId, messageId, actor.userId(), ReceiptStore.delivered(), now);
        // First delivery only. Every device acks every message, so publishing per ack would turn each message into
        // one outbox row per device per recipient; the receipt's monotonic guard already knows which ack was first.
        if (recorded > 0) {
            events.publish(new MessagingEvents.MessageDelivered(
                    null, messageId, conversationId, actor.userId(), now, now));
        }
    }
}
