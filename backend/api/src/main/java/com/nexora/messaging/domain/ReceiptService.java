package com.nexora.messaging.domain;

import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.ReceiptStore;
import com.nexora.platform.error.ErrorCode;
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
    private final ParticipantRepository participants;
    private final MessageRepository messages;
    private final ConversationMembership membership;
    private final PrivacyDecisionService privacy;
    private final Clock clock;

    public ReceiptService(ReceiptStore receipts,
                          ParticipantRepository participants,
                          MessageRepository messages,
                          ConversationMembership membership,
                          PrivacyDecisionService privacy,
                          Clock clock) {
        this.receipts = receipts;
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
        ParticipantEntity self = membership.require(actor, conversationId);

        MessageEntity through = messages.findInConversation(conversationId, throughMessageId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND));

        Instant readAt = clock.instant();

        // Always advance the caller's own marker. See the class comment: this is their state, not a disclosure.
        self.markRead(through.getId(), readAt);
        participants.save(self);

        boolean sharesReceipts = privacy.settingsOf(actor.userId())
                .flag(PrivacySetting.READ_RECEIPTS);
        if (!sharesReceipts) {
            log.debug("Read marker advanced for {} without receipts: setting is off", actor.userId());
            return 0;
        }

        // Bounded by the message's timestamp rather than by `now`, so a client reporting an older message does not
        // mark everything newer as read too.
        return receipts.markReadThrough(conversationId, actor.userId(), through.getCreatedAt());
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
        membership.require(actor, conversationId);
        messages.findInConversation(conversationId, messageId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND));
        receipts.record(conversationId, messageId, actor.userId(), ReceiptStore.delivered(),
                clock.instant());
    }
}
