package com.nexora.messaging.domain;

import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.MessageRequestState;
import com.nexora.messaging.api.MessageView;
import com.nexora.messaging.api.MessagingEvents;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.HiddenMessageStore;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.MessageRequestRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.PresenceStore;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.text.LinearScanner;
import com.nexora.platform.text.SimHash;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Sending, reading and deleting messages.
 *
 * <h2>A filtered message is stored, not refused</h2>
 * When the recipient's {@code WHO_CAN_MESSAGE} does not admit the sender, the message is still written — it lands
 * in a {@link MessageRequestState#PENDING} request. No notification, no badge, no push, and the body is not
 * previewed until the recipient accepts. Refusing outright would tell a spammer they had been filtered, which is a
 * signal to retry from a new account; a silent queue gives them nothing to react to and gives the recipient a
 * single place to make one decision instead of many.
 *
 * <p>Two things do refuse: a block, and a previous decline. Both are permanent decisions the recipient has already
 * made, and honouring them silently would mean storing messages that can never be delivered.
 *
 * <h2>Nexora does not implement end-to-end encryption</h2>
 * Bodies are stored as plain text. TLS in transit and storage-layer encryption at rest are real and are not E2EE.
 * See {@code docs/security/PRIVACY_MODEL.md#messaging}. Nothing in this class may imply otherwise.
 */
@Service
public class MessageService {

    private static final Logger log = LoggerFactory.getLogger(MessageService.class);

    /**
     * Per-conversation brake, distinct from the global send limiter.
     *
     * <p>Sixty messages an hour into one conversation. The global {@code MESSAGE_SEND} bucket is 600/hour, which a
     * determined single-target campaign never reaches — somebody can send one person hundreds of messages while
     * staying well inside a limit designed for total volume. This is the bound that makes that harder, and it is
     * the same shape as {@code CommentService}'s pile-on brake.
     *
     * <p>Deliberately generous, because two people having an argument or a fast conversation legitimately exchange
     * a lot of messages, and a limit that catches them is worse than one that catches fewer abusers.
     */
    private static final Duration PILE_ON_WINDOW = Duration.ofHours(1);
    private static final long PILE_ON_LIMIT = 60;

    /** Window for the cross-recipient duplicate signal. */
    private static final Duration DUPLICATE_WINDOW = Duration.ofHours(6);

    /**
     * How many distinct recipients may receive the same body before it is logged as a spam signal.
     *
     * <p>A signal only, never a refusal — the same decision {@code PostService} records for near-duplicate posts.
     * The most-duplicated messages on any platform are innocent ("thanks!", "on my way"), and a write-time refusal
     * would hit those hardest while a determined spammer changes one character. The right consumer is the
     * moderation queue, where a human sees a cluster of recipients.
     */
    private static final long DUPLICATE_RECIPIENT_SIGNAL = 5;

    private final MessageRepository messages;
    private final ConversationRepository conversations;
    private final ParticipantRepository participants;
    private final MessageRequestRepository requests;
    private final ConversationMembership membership;
    private final ConversationProjector projector;
    private final HiddenMessageStore hidden;
    private final PresenceStore presence;
    private final MediaAccess media;
    private final PrivacyDecisionService privacy;
    private final SocialGraph socialGraph;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final Clock clock;
    private final NexoraProperties.Limits limits;

    public MessageService(MessageRepository messages,
                          ConversationRepository conversations,
                          ParticipantRepository participants,
                          MessageRequestRepository requests,
                          ConversationMembership membership,
                          ConversationProjector projector,
                          HiddenMessageStore hidden,
                          PresenceStore presence,
                          MediaAccess media,
                          PrivacyDecisionService privacy,
                          SocialGraph socialGraph,
                          RateLimiter rateLimiter,
                          DomainEventPublisher events,
                          Clock clock,
                          NexoraProperties properties) {
        this.messages = messages;
        this.conversations = conversations;
        this.participants = participants;
        this.requests = requests;
        this.membership = membership;
        this.projector = projector;
        this.hidden = hidden;
        this.presence = presence;
        this.media = media;
        this.privacy = privacy;
        this.socialGraph = socialGraph;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.clock = clock;
        this.limits = properties.limits();
    }

    // ------------------------------------------------------------------ send

    /**
     * Sends a message.
     *
     * @param clientId    the sender's correlation token, echoed back so an optimistic bubble reconciles
     * @param mediaAssetId an asset the sender already uploaded, or null
     * @throws NexoraException {@code CONVERSATION_NOT_FOUND} for a non-member, {@code MESSAGE_NOT_PERMITTED} for a
     *         block or a prior decline, {@code VALIDATION_FAILED} for an empty or over-long body,
     *         {@code RATE_LIMITED} for either brake
     */
    @Transactional
    public Sent send(NexoraPrincipal actor, UUID conversationId, String body, UUID replyToMessageId,
                     UUID mediaAssetId, String clientId) {
        UUID senderId = actor.userId();
        rateLimiter.consumeOrThrow(RateLimitPolicy.MESSAGE_SEND, RateLimiter.userKey(senderId));

        ConversationMembership.Resolved resolved =
                membership.requireWithConversation(actor, conversationId);
        ConversationEntity conversation = resolved.conversation();

        String text = normalise(body);
        boolean hasMedia = mediaAssetId != null;
        if ((text == null || text.isBlank()) && !hasMedia) {
            throw NexoraException.validation("body", "REQUIRED", "Write something first.");
        }
        if (text != null && LinearScanner.codePointLength(text) > limits.messageBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Messages can be up to %d characters.".formatted(limits.messageBodyMaxChars()));
        }

        Instant now = clock.instant();
        List<ParticipantEntity> members = participants.findActiveMembers(conversationId);
        List<UUID> recipientIds = members.stream()
                .map(ParticipantEntity::getUserId)
                .filter(id -> !id.equals(senderId))
                .toList();

        // The per-conversation brake, before any expensive check and skipped for a group the sender is talking in
        // normally. Applies to direct conversations, where one-sided volume is the abuse shape.
        if (conversation.isDirect()) {
            long recent = messages.countBySenderInConversationSince(
                    conversationId, senderId, now.minus(PILE_ON_WINDOW));
            if (recent >= PILE_ON_LIMIT) {
                log.info("Message refused: {} has sent {} messages to conversation {} within {}",
                        senderId, recent, conversationId, PILE_ON_WINDOW);
                throw NexoraException.rateLimited(PILE_ON_WINDOW.toSeconds());
            }
        }

        // A block refuses, in either direction, for every recipient. In a group this drops the message rather than
        // delivering it to a thread containing somebody who has blocked the sender — the alternative, partial
        // delivery, would let a blocked person reach somebody through a shared group.
        for (UUID recipientId : recipientIds) {
            if (socialGraph.blockedEitherWay(senderId, recipientId)) {
                log.debug("Message refused in {}: blocked pair with {}", conversationId, recipientId);
                throw new NexoraException(ErrorCode.MESSAGE_NOT_PERMITTED);
            }
        }

        // Deliverability. A direct conversation with a recipient whose settings do not admit the sender becomes a
        // message request rather than a refusal.
        Deliverability deliverability = resolveDeliverability(actor, conversation, recipientIds, now);

        MessageEntity.Kind kind = hasMedia ? MessageEntity.Kind.IMAGE : MessageEntity.Kind.TEXT;
        Long simhash = text == null ? null : SimHash.of(text);

        UUID replyTo = validateReplyTarget(conversationId, replyToMessageId,
                resolved.participant().getJoinedAt());

        UUID messageId = Uuid7.generate();

        // Media is claimed before the insert so the message is written once, with its final asset id. Both happen in
        // this transaction, so a failure on either rolls back the other and no asset is left claimed by a message
        // that does not exist. attach() verifies ownership and throws only when the asset belongs to somebody else.
        UUID resolvedAsset = null;
        if (hasMedia) {
            List<UUID> attached = media.attach(senderId, MediaAccess.AttachmentTarget.MESSAGE,
                    messageId, List.of(mediaAssetId));
            if (attached.isEmpty()) {
                // A stale asset id, usually a client retrying with an expired upload. The text still sends — losing
                // what somebody typed because their upload expired is worse than sending it without the picture.
                log.info("Message {} sending without media: asset {} was not attachable",
                        messageId, mediaAssetId);
                if (text == null || text.isBlank()) {
                    // Nothing left to send.
                    throw NexoraException.validation("mediaAssetId", "UNAVAILABLE",
                            "That attachment is no longer available.");
                }
            } else {
                resolvedAsset = attached.get(0);
            }
        }

        MessageEntity.Kind resolvedKind =
                resolvedAsset == null ? MessageEntity.Kind.TEXT : kind;
        MessageEntity message = MessageEntity.of(messageId, conversationId, senderId, resolvedKind,
                text, replyTo, resolvedAsset, clientId, simhash, now);
        messages.save(message);

        conversation.recordMessage(messageId, now);
        conversations.save(conversation);

        // The sender has plainly stopped typing.
        presence.stopTyping(conversationId, senderId);

        if (simhash != null && conversation.isDirect()) {
            long duplicateRecipients = messages.countRecentDuplicateRecipients(
                    senderId, simhash, now.minus(DUPLICATE_WINDOW));
            if (duplicateRecipients >= DUPLICATE_RECIPIENT_SIGNAL) {
                // Logged, not refused. See DUPLICATE_RECIPIENT_SIGNAL.
                log.warn("DM duplicate signal: {} has sent the same body to {} conversations in {}",
                        senderId, duplicateRecipients, DUPLICATE_WINDOW);
            }
        }

        // Only a deliverable message is announced. Publishing for a pending request and filtering downstream would
        // put the decision in the consumer, where the next consumer would forget it.
        if (deliverability.deliverable()) {
            events.publish(new MessagingEvents.MessageSent(
                    Uuid7.generate(), messageId, conversationId, senderId, recipientIds,
                    kind.name(), conversation.isGroup(), replyTo, now, now));
        } else {
            log.info("Message {} stored pending request {} — not delivered",
                    messageId, deliverability.requestId());
        }

        List<MessageView> rendered = projector.projectMessages(actor, conversationId,
                List.of(message), Set.of());
        return new Sent(rendered.isEmpty() ? null : rendered.get(0), deliverability.deliverable(),
                deliverability.requestId());
    }

    /**
     * Decides whether this message is deliverable, creating a request row if not.
     *
     * <p>Only direct conversations are gated. A group is gated at add time by {@code WHO_CAN_ADD_TO_GROUP}: once
     * somebody is in a group, messages to that group are not individually filtered, because a group where half the
     * members silently do not receive half the messages is not a conversation.
     */
    private Deliverability resolveDeliverability(NexoraPrincipal actor, ConversationEntity conversation,
                                                 List<UUID> recipientIds, Instant now) {
        if (!conversation.isDirect()) {
            // A group is gated at add time by WHO_CAN_ADD_TO_GROUP. Messages to a group are not individually
            // filtered: a group where half the members silently do not receive half the messages is not a
            // conversation.
            return new Deliverability(true, null);
        }

        UUID senderId = actor.userId();

        // Request rows are consulted for the CONVERSATION, not for a currently-active recipient, and that
        // distinction is the whole of a defect this originally had. Declining leaves the request DECLINED *and*
        // makes the decliner leave the conversation — so keying the lookup on the active recipient list found no
        // recipient, fell through to the "no recipients" case, and reported the message as deliverable. The
        // decline held for `openDirect` and silently stopped holding for `send`, which is the half that matters:
        // the person who refused contact would have kept receiving it.
        List<MessageRequestEntity> onConversation = requests.findAllForConversation(conversation.getId());

        for (MessageRequestEntity request : onConversation) {
            if (request.getState() == MessageRequestState.DECLINED) {
                // Permanent, and refused rather than stored: a message here can never reach anybody, and keeping
                // it would grow a queue nobody will ever read.
                log.debug("Message refused in {}: request {} was declined",
                        conversation.getId(), request.getId());
                throw new NexoraException(ErrorCode.MESSAGE_NOT_PERMITTED);
            }
        }
        for (MessageRequestEntity request : onConversation) {
            if (request.getState() == MessageRequestState.PENDING) {
                return new Deliverability(false, request.getId());
            }
        }
        for (MessageRequestEntity request : onConversation) {
            if (request.getState() == MessageRequestState.ACCEPTED) {
                return new Deliverability(true, request.getId());
            }
        }

        if (recipientIds.size() != 1) {
            // Nobody left to deliver to — the other participant has left a direct conversation. Stored but not
            // announced, rather than refused: the sender's own thread is still theirs, and hard-failing a send
            // because the other side closed the window is a worse experience than a message that sits unread.
            log.debug("Message in {} has no active recipient; stored without delivery",
                    conversation.getId());
            return new Deliverability(false, null);
        }
        UUID recipientId = recipientIds.get(0);

        // No request row. If the recipient's setting admits the sender this is an ordinary conversation and no row
        // is created — the overwhelming majority never need one.
        boolean permitted = !privacy.canInteract(actor, recipientId, PrivacySetting.WHO_CAN_MESSAGE,
                ErrorCode.MESSAGE_NOT_PERMITTED).isDenied();
        if (permitted) {
            return new Deliverability(true, null);
        }

        MessageRequestEntity request = MessageRequestEntity.pending(
                Uuid7.generate(), conversation.getId(), senderId, recipientId, now);
        requests.save(request);
        log.info("Message request {} opened: {} → {}", request.getId(), senderId, recipientId);
        return new Deliverability(false, request.getId());
    }

    /**
     * Validates a reply target.
     *
     * <p>Must be in the same conversation and visible to the replier. A crafted {@code replyToMessageId} pointing
     * at another conversation would otherwise render a preview of a message the sender cannot see — the
     * conversation scope on the query is what prevents it, and returning null rather than throwing keeps a stale
     * client reply from losing the text.
     */
    private UUID validateReplyTarget(UUID conversationId, UUID replyToMessageId, Instant joinedAt) {
        if (replyToMessageId == null) {
            return null;
        }
        return messages.findInConversation(conversationId, replyToMessageId)
                .filter(target -> target.isVisibleToMemberJoinedAt(joinedAt))
                .map(MessageEntity::getId)
                .orElse(null);
    }

    // ------------------------------------------------------------------ read

    /**
     * A conversation's history, newest first.
     *
     * <p>Bounded below by the caller's {@code joinedAt}, so messages predating their membership are not returned.
     * Messages the caller has hidden for themselves are removed after the page is fetched rather than joined out,
     * which keeps the page a predictable size — see {@link HiddenMessageStore#hiddenIn}.
     */
    @Transactional(readOnly = true)
    public List<MessageView> history(NexoraPrincipal actor, UUID conversationId, Instant before,
                                    int limit) {
        ParticipantEntity self = membership.require(actor, conversationId);
        int capped = Math.min(Math.max(limit, 1), limits.pageSizeMax());

        List<MessageEntity> page = messages.findHistory(conversationId, self.getJoinedAt(), before,
                Limit.of(capped));
        Set<UUID> hiddenIds = hidden.hiddenIn(conversationId, actor.userId(),
                ConversationProjector.hiddenScanLimit());

        List<MessageEntity> visible = page.stream()
                .filter(message -> !hiddenIds.contains(message.getId()))
                .toList();

        return projector.projectMessages(actor, conversationId, visible, hiddenIds);
    }

    /**
     * One message, as a specific caller may see it.
     *
     * <p>Added for the realtime gateway, which learns only that <em>a</em> message exists — the bus notice
     * carries an id and no body, on purpose — and must then produce the frame each subscriber is entitled to.
     * Doing that through this method rather than from the notice is what makes fan-out honest: the membership
     * check, the {@code joinedAt} lower bound, the per-caller hidden set and the unsend tombstone all apply at
     * <b>delivery</b> time. A body captured when the message was sent and pushed to whoever is listening a
     * moment later would survive an unsend and could reach somebody who has since left the conversation.
     *
     * <p>Empty, rather than an exception, for a message that exists but this caller may not see — one sent
     * before they joined, or hidden for them. The gateway turns that into "send nothing", which is the
     * correct behaviour and not an error. A genuine non-member still gets
     * {@code CONVERSATION_NOT_FOUND} from the membership gate, because that is a different question with a
     * different answer.
     *
     * @throws NexoraException {@code CONVERSATION_NOT_FOUND} when the caller is not an active participant
     */
    @Transactional(readOnly = true)
    public Optional<MessageView> one(NexoraPrincipal actor, UUID conversationId, UUID messageId) {
        ParticipantEntity self = membership.require(actor, conversationId);

        Optional<MessageEntity> found = messages.findInConversation(conversationId, messageId);
        if (found.isEmpty()) {
            return Optional.empty();
        }
        MessageEntity message = found.get();

        // The same lower bound history applies. Re-added group members must not receive a live message that
        // predates the membership they hold now.
        if (message.getCreatedAt().isBefore(self.getJoinedAt())) {
            return Optional.empty();
        }

        Set<UUID> hiddenIds = hidden.hiddenIn(conversationId, actor.userId(),
                ConversationProjector.hiddenScanLimit());
        if (hiddenIds.contains(messageId)) {
            return Optional.empty();
        }

        List<MessageView> projected =
                projector.projectMessages(actor, conversationId, List.of(message), hiddenIds);
        return projected.isEmpty() ? Optional.empty() : Optional.of(projected.get(0));
    }

    // ------------------------------------------------------------------ delete

    /**
     * Unsends a message for everyone.
     *
     * <p>Only the sender, and only inside {@code messageDeleteWindow}. A window rather than forever because a
     * message somebody has already read and replied to cannot meaningfully be withdrawn, and letting a sender
     * rewrite a week-old conversation is a way to make somebody doubt what they remember.
     *
     * <p>The body and the media pointer are cleared, not merely flagged. A soft delete that keeps the text is not
     * an unsend.
     *
     * @throws NexoraException {@code MESSAGE_NOT_FOUND} for another account's message — never {@code FORBIDDEN},
     *         because confirming a message exists but is not yours is a disclosure
     */
    @Transactional
    public void deleteForEveryone(NexoraPrincipal actor, UUID conversationId, UUID messageId) {
        membership.require(actor, conversationId);
        MessageEntity message = messages.findInConversation(conversationId, messageId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND));

        if (!message.getSenderId().equals(actor.userId())) {
            throw NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND);
        }
        if (message.isDeletedForEveryone()) {
            // Idempotent: a retry is not an error.
            return;
        }

        Instant now = clock.instant();
        if (!message.withinDeleteWindow(now, limits.messageDeleteWindow())) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }

        UUID attachedMedia = message.getMediaAssetId();
        message.deleteForEveryone(now);
        messages.save(message);

        if (attachedMedia != null) {
            // Releases the asset so the orphan reaper collects it. Inside this transaction, so a rollback does not
            // detach media from a message that still references it.
            media.detachAll(MediaAccess.AttachmentTarget.MESSAGE, messageId);
        }

        conversations.findById(conversationId).ifPresent(conversation -> {
            conversation.clearTailIfLast(messageId);
            conversations.save(conversation);
        });

        log.info("Message {} unsent by {}", messageId, actor.userId());
    }

    /**
     * Hides a message for the caller only.
     *
     * <p>Everyone else's copy is untouched, because it is theirs. Permitted for any message the caller can see,
     * including somebody else's — "delete for me" on a message you did not send is the normal case.
     */
    @Transactional
    public void deleteForSelf(NexoraPrincipal actor, UUID conversationId, UUID messageId) {
        ParticipantEntity self = membership.require(actor, conversationId);
        MessageEntity message = messages.findInConversation(conversationId, messageId)
                .filter(candidate -> candidate.isVisibleToMemberJoinedAt(self.getJoinedAt()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND));

        hidden.hide(conversationId, message.getId(), actor.userId(), clock.instant());
        log.debug("Message {} hidden for {}", messageId, actor.userId());
    }

    /**
     * Edits a message.
     *
     * <p>Same window as unsending, and the same reasoning. {@code editedAt} is set and surfaced, so a reader always
     * knows the text changed — an edit nobody can see is indistinguishable from gaslighting.
     */
    @Transactional
    public MessageView edit(NexoraPrincipal actor, UUID conversationId, UUID messageId, String body) {
        membership.require(actor, conversationId);
        MessageEntity message = messages.findInConversation(conversationId, messageId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND));

        if (!message.getSenderId().equals(actor.userId()) || message.isDeletedForEveryone()) {
            throw NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND);
        }
        if (message.isSystem()) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }

        String text = normalise(body);
        if (text == null || text.isBlank()) {
            throw NexoraException.validation("body", "REQUIRED", "Write something first.");
        }
        if (LinearScanner.codePointLength(text) > limits.messageBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Messages can be up to %d characters.".formatted(limits.messageBodyMaxChars()));
        }

        Instant now = clock.instant();
        if (!message.withinDeleteWindow(now, limits.messageDeleteWindow())) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }

        message.edit(text, now);
        messages.save(message);

        List<MessageView> rendered =
                projector.projectMessages(actor, conversationId, List.of(message), Set.of());
        return rendered.isEmpty() ? null : rendered.get(0);
    }

    // ------------------------------------------------------------------ helpers

    /**
     * Trims and collapses a body.
     *
     * <p>Leading and trailing whitespace only. Internal formatting is the sender's, and normalising it away would
     * silently rewrite what somebody wrote.
     */
    private static String normalise(String body) {
        if (body == null) {
            return null;
        }
        String trimmed = body.strip();
        return trimmed.isEmpty() ? null : trimmed;
    }

    /**
     * @param deliverable false when the message went into a pending request queue. The sender is <b>not</b> told
     *                    which — see {@link MessageService} — so the controller must not surface this to the
     *                    sender of a first contact
     */
    private record Deliverability(boolean deliverable, UUID requestId) {
    }

    /**
     * @param message     the stored message as its sender sees it
     * @param delivered   whether it was announced. Surfaced to the <b>recipient's</b> client on acceptance, never
     *                    to the sender as "you were filtered"
     * @param requestId   the gating request, when there is one
     */
    public record Sent(MessageView message, boolean delivered, UUID requestId) {
    }
}
