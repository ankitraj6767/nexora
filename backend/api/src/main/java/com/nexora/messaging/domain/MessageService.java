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
import com.nexora.platform.crypto.Hashing;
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
import java.util.Map;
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
    /** The recipient's temporary interaction limits: a limited sender's direct messages go to requests. */
    private final com.nexora.socialgraph.api.InteractionLimits interactionLimits;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final Clock clock;
    /** Limits with runtime overrides applied; read through {@link #limits()} at the point of use. */
    private final com.nexora.platform.config.EffectiveLimits effectiveLimits;
    private final com.nexora.platform.security.LinkGuard linkGuard;
    private final org.springframework.beans.factory.ObjectProvider<
            com.nexora.platform.security.signal.SecuritySignals> signals;
    private final com.nexora.messaging.infrastructure.MessageAttachmentStore attachments;
    private final com.nexora.messaging.infrastructure.MessageSearchStore search;
    private final com.nexora.media.api.AttachmentLimits attachmentLimits;
    private final com.nexora.platform.pagination.SignedCursor cursors;
    /** One transaction per forward target, so one refused target cannot roll back the others. */
    private final org.springframework.transaction.support.TransactionTemplate perTarget;
    private final org.springframework.transaction.support.TransactionTemplate readOnly;
    /** The global unread badge cache ({@code unread:conversations:<userId>}); null means uncached. */
    private final com.nexora.platform.cache.CachePort cache;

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
                          NexoraProperties properties,
                          com.nexora.platform.config.EffectiveLimits effectiveLimits,
                          com.nexora.messaging.infrastructure.MessageAttachmentStore attachments,
                          com.nexora.messaging.infrastructure.MessageSearchStore search,
                          com.nexora.media.api.AttachmentLimits attachmentLimits,
                          com.nexora.platform.pagination.SignedCursor cursors,
                          org.springframework.transaction.PlatformTransactionManager transactions,
                          com.nexora.platform.security.LinkGuard linkGuard,
                          org.springframework.beans.factory.ObjectProvider<
                                  com.nexora.platform.security.signal.SecuritySignals> signals,
                          com.nexora.socialgraph.api.InteractionLimits interactionLimits) {
        this(messages, conversations, participants, requests, membership, projector, hidden, presence, media,
                privacy, socialGraph, rateLimiter, events, clock, properties, effectiveLimits, attachments, search,
                attachmentLimits, cursors, transactions, linkGuard, signals, interactionLimits, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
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
                          NexoraProperties properties,
                          com.nexora.platform.config.EffectiveLimits effectiveLimits,
                          com.nexora.messaging.infrastructure.MessageAttachmentStore attachments,
                          com.nexora.messaging.infrastructure.MessageSearchStore search,
                          com.nexora.media.api.AttachmentLimits attachmentLimits,
                          com.nexora.platform.pagination.SignedCursor cursors,
                          org.springframework.transaction.PlatformTransactionManager transactions,
                          com.nexora.platform.security.LinkGuard linkGuard,
                          org.springframework.beans.factory.ObjectProvider<
                                  com.nexora.platform.security.signal.SecuritySignals> signals,
                          com.nexora.socialgraph.api.InteractionLimits interactionLimits,
                          com.nexora.platform.cache.CachePort cache) {
        this.cache = cache;
        this.interactionLimits = interactionLimits;
        this.linkGuard = linkGuard;
        this.signals = signals;
        this.attachments = attachments;
        this.search = search;
        this.attachmentLimits = attachmentLimits;
        this.cursors = cursors;
        this.perTarget = new org.springframework.transaction.support.TransactionTemplate(transactions);
        this.perTarget.setPropagationBehavior(
                org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.readOnly = new org.springframework.transaction.support.TransactionTemplate(transactions);
        this.readOnly.setReadOnly(true);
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
        this.effectiveLimits = effectiveLimits;
    }

    // ------------------------------------------------------------------ send

    /**
     * Sends a message with at most one attachment — the original shape, kept for the realtime gateway and for
     * clients that send {@code mediaAssetId}.
     */
    @Transactional
    public Sent send(NexoraPrincipal actor, UUID conversationId, String body, UUID replyToMessageId,
                     UUID mediaAssetId, String clientId) {
        return send(actor, conversationId, new Outgoing(body, replyToMessageId,
                mediaAssetId == null ? List.of() : List.of(mediaAssetId), clientId));
    }

    /**
     * Sends a message.
     *
     * @throws NexoraException {@code CONVERSATION_NOT_FOUND} for a non-member, {@code MESSAGE_NOT_PERMITTED} for a
     *         block or a prior decline, {@code VALIDATION_FAILED} for an empty or over-long body or an attachment
     *         combination a message cannot carry, {@code RATE_LIMITED} for either brake
     */
    @Transactional
    public Sent send(NexoraPrincipal actor, UUID conversationId, Outgoing outgoing) {
        List<UUID> requested = outgoing.mediaAssetIds() == null
                ? List.of()
                : outgoing.mediaAssetIds().stream().filter(java.util.Objects::nonNull).distinct().toList();
        return deliver(actor, conversationId, normalise(outgoing.body()), outgoing.replyToMessageId(),
                AttachmentPlan.claim(requested), outgoing.clientId(), null);
    }

    /**
     * What a client sends.
     *
     * @param mediaAssetIds assets the sender uploaded, in display order: up to ten photos/videos/GIFs, or one voice
     *                      note, or one document. Stale ids are dropped rather than failing the message
     */
    public record Outgoing(String body, UUID replyToMessageId, List<UUID> mediaAssetIds, String clientId) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "Outgoing[bodyLength=%d, replyTo=%s, media=%d]".formatted(body == null ? 0 : body.length(),
                    replyToMessageId, mediaAssetIds == null ? 0 : mediaAssetIds.size());
        }
    }

    /**
     * How a message's attachments are obtained: claimed from the sender's own uploads, or — for a forward —
     * referenced from the message being forwarded, whose assets are already attached to it.
     */
    private record AttachmentPlan(List<UUID> assetIds, boolean reuse) {
        static AttachmentPlan claim(List<UUID> requested) {
            return new AttachmentPlan(requested, false);
        }

        static AttachmentPlan reuse(List<UUID> existing) {
            return new AttachmentPlan(existing, true);
        }

        boolean any() {
            return !assetIds.isEmpty();
        }
    }

    /**
     * The one write path every message takes — sent, or forwarded — so a forward is gated exactly like a send:
     * the same rate limit, membership check, per-conversation brake, block check, and deliverability rules
     * including message requests and prior declines.
     */
    private Sent deliver(NexoraPrincipal actor, UUID conversationId, String text, UUID replyToMessageId,
                         AttachmentPlan plan, String clientId, UUID forwardedFromMessageId) {
        return deliver(actor, conversationId, text, replyToMessageId, plan, clientId, forwardedFromMessageId, null);
    }

    /**
     * Sends a reply to a story into a conversation, through the same write path as every other message — the
     * rate limit, membership, the per-conversation brake, blocks in either direction, message requests,
     * declines and {@code WHO_CAN_MESSAGE}. Text only.
     *
     * <p>Reached from {@code stories} through {@link com.nexora.messaging.api.StoryReplyDelivery}, never from a
     * client directly: the story's visibility to the sender is checked there, before this is called.
     */
    @Transactional
    public Sent sendStoryReply(NexoraPrincipal actor, UUID conversationId, String body, UUID storyId,
                               String clientId) {
        if (storyId == null) {
            throw NexoraException.validation("storyId", "REQUIRED", "Choose a story to reply to.");
        }
        return deliver(actor, conversationId, normalise(body), null, AttachmentPlan.claim(List.of()), clientId,
                null, storyId);
    }

    private Sent deliver(NexoraPrincipal actor, UUID conversationId, String text, UUID replyToMessageId,
                         AttachmentPlan plan, String clientId, UUID forwardedFromMessageId, UUID storyId) {
        UUID senderId = actor.userId();
        rateLimiter.consumeOrThrow(RateLimitPolicy.MESSAGE_SEND, RateLimiter.userKey(senderId));

        ConversationMembership.Resolved resolved =
                membership.requireWithConversation(actor, conversationId);
        ConversationEntity conversation = resolved.conversation();

        String fingerprint = null;
        if (clientId != null && !clientId.isBlank()) {
            if (clientId.length() > 64) {
                throw NexoraException.validation("clientId", "TOO_LONG", "Choose a shorter message reference.");
            }
            fingerprint = sendFingerprint(text, replyToMessageId, plan, forwardedFromMessageId, storyId);
            int key = java.nio.ByteBuffer.wrap(Hashing.sha256(conversationId + ":" + senderId + ":" + clientId))
                    .getInt();
            messages.lockSendReceipt(key);
            List<MessageEntity> prior = messages.findSendReceipts(conversationId, senderId, clientId, Limit.of(2));
            if (!prior.isEmpty()) {
                return replaySend(actor, conversationId, resolved.participant(), fingerprint, prior);
            }
        }

        boolean hasMedia = plan.any();
        if ((text == null || text.isBlank()) && !hasMedia) {
            throw NexoraException.validation("body", "REQUIRED", "Write something first.");
        }
        if (text != null && LinearScanner.codePointLength(text) > limits().messageBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Messages can be up to %d characters.".formatted(limits().messageBodyMaxChars()));
        }
        if (text != null) {
            // BLOCKED domains refuse the send (LINK_BLOCKED); SUSPICIOUS ones are recorded and delivered.
            linkGuard.check(text, "message", senderId);
        }
        if (plan.assetIds().size() > attachmentLimits.maxPerMessage()) {
            throw NexoraException.validation("mediaAssetIds", "TOO_MANY",
                    "A message can carry up to %d attachments.".formatted(attachmentLimits.maxPerMessage()));
        }

        // The combination is validated against the assets' own kinds before anything is written, so a refused
        // album costs the sender nothing but the error. Kinds of assets that are gone are simply absent here, and
        // a stale id is handled below exactly as before.
        Map<UUID, String> requestedKinds = hasMedia ? media.kindsOf(plan.assetIds()) : Map.of();
        MessageAttachments.kindOf(plan.assetIds().stream()
                .map(requestedKinds::get)
                .filter(java.util.Objects::nonNull)
                .toList(), attachmentLimits.maxPerMessage());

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

        Long simhash = text == null ? null : SimHash.of(text);

        UUID replyTo = validateReplyTarget(conversationId, replyToMessageId,
                resolved.participant().getJoinedAt());

        UUID messageId = Uuid7.generate();

        // Media is claimed before the insert so the message is written once, with its final asset ids. Both happen
        // in this transaction, so a failure on either rolls back the other and no asset is left claimed by a
        // message that does not exist. attach() verifies ownership and throws only when the asset belongs to
        // somebody else. A forward claims nothing: its assets stay attached to the original and are referenced.
        List<UUID> attached;
        if (!hasMedia) {
            attached = List.of();
        } else if (plan.reuse()) {
            attached = plan.assetIds().stream().filter(requestedKinds::containsKey).toList();
        } else {
            attached = media.attach(senderId, MediaAccess.AttachmentTarget.MESSAGE, messageId, plan.assetIds());
        }
        if (hasMedia && attached.isEmpty()) {
            // A stale asset id, usually a client retrying with an expired upload. The text still sends — losing
            // what somebody typed because their upload expired is worse than sending it without the picture.
            log.info("Message {} sending without media: none of {} asset(s) was attachable",
                    messageId, plan.assetIds().size());
            if (text == null || text.isBlank()) {
                // Nothing left to send.
                throw NexoraException.validation("mediaAssetId", "UNAVAILABLE",
                        "That attachment is no longer available.");
            }
        }

        MessageEntity.Kind resolvedKind = MessageAttachments.kindOf(
                attached.stream().map(requestedKinds::get).filter(java.util.Objects::nonNull).toList(),
                attachmentLimits.maxPerMessage());
        UUID legacyAsset = attached.isEmpty() ? null : attached.getFirst();
        // PostgreSQL stores message timestamps at microsecond precision. Match its nearest-microsecond
        // rounding (including second carry) in the initial receipt and persisted sort key, while keeping
        // the raw operation clock for timing decisions and the domain event's occurredAt.
        Instant sentAt = now.plusNanos(500).truncatedTo(java.time.temporal.ChronoUnit.MICROS);
        MessageEntity message = storyId != null
                ? MessageEntity.storyReply(messageId, conversationId, senderId, text, storyId, clientId, simhash, sentAt)
                : forwardedFromMessageId == null
                ? MessageEntity.of(messageId, conversationId, senderId, resolvedKind, text, replyTo, legacyAsset,
                        clientId, simhash, sentAt)
                : MessageEntity.forwarded(messageId, conversationId, senderId, resolvedKind, text, legacyAsset,
                        forwardedFromMessageId, simhash, sentAt);
        if (storyId != null) {
            resolvedKind = MessageEntity.Kind.STORY_REPLY;
        }
        if (fingerprint != null) {
            message.recordSendReceipt(fingerprint, deliverability.deliverable(), deliverability.requestId());
        }
        messages.save(message);
        // Every active recipient, deliverable or not: a message stored pending a request still satisfies the badge
        // query for them. Quiet — a Redis blip must not fail a send; the 30 s TTL bounds a lost eviction.
        com.nexora.platform.cache.UnreadCounts.evictQuietly(cache,
                com.nexora.platform.cache.UnreadCounts.CONVERSATIONS, recipientIds);
        if (!attached.isEmpty()) {
            attachments.insert(conversationId, messageId, attached);
        }

        if (conversations.appendMessageReceipt(conversationId, messageId, sentAt) != 1) {
            throw NexoraException.notFound(ErrorCode.CONVERSATION_NOT_FOUND);
        }

        // The sender has plainly stopped typing.
        presence.stopTyping(conversationId, senderId);

        if (simhash != null && conversation.isDirect()) {
            long duplicateRecipients = messages.countRecentDuplicateRecipients(
                    senderId, simhash, now.minus(DUPLICATE_WINDOW));
            if (duplicateRecipients >= DUPLICATE_RECIPIENT_SIGNAL) {
                // Logged, not refused. See DUPLICATE_RECIPIENT_SIGNAL.
                log.warn("DM duplicate signal: {} has sent the same body to {} conversations in {}",
                        senderId, duplicateRecipients, DUPLICATE_WINDOW);
                com.nexora.platform.security.signal.SecuritySignals sink = signals.getIfAvailable();
                if (sink != null) {
                    // About the sender, aggregated per sender per hash per day. Counts only; never the text.
                    sink.record(com.nexora.platform.security.signal.SecuritySignals.Signal.about(
                            com.nexora.platform.security.signal.SignalType.DUPLICATE_CONTENT, senderId,
                            Math.min(1.0, 0.2 + 0.05 * duplicateRecipients), "message-simhash",
                            java.util.Map.of("surface", "message",
                                    "conversations", Long.toString(duplicateRecipients)),
                            "DUPLICATE_DM:" + senderId + ":" + simhash + ":" + now.toString().substring(0, 10)));
                }
            }
        }

        // Only a deliverable message is announced. Publishing for a pending request and filtering downstream would
        // put the decision in the consumer, where the next consumer would forget it.
        //
        // The kind is the resolved one. It used to be the requested one, so a message whose only attachment had
        // gone stale was stored as TEXT and announced as IMAGE.
        if (deliverability.deliverable()) {
            events.publish(new MessagingEvents.MessageSent(
                    Uuid7.generate(), messageId, conversationId, senderId, recipientIds,
                    resolvedKind.name(), conversation.isGroup(), replyTo, sentAt, now));
        } else {
            log.info("Message {} stored pending request {} — not delivered",
                    messageId, deliverability.requestId());
        }

        List<MessageView> rendered = projector.projectMessages(actor, conversationId,
                List.of(message), Set.of());
        return new Sent(rendered.isEmpty() ? null : rendered.get(0), deliverability.deliverable(),
                deliverability.requestId());
    }

    private static String sendFingerprint(String text, UUID replyTo, AttachmentPlan plan, UUID forwarded, UUID story) {
        // Length prefix distinguishes null, empty, delimiters and arbitrary Unicode in the normalized body.
        String body = text == null ? "-1:" : text.length() + ":" + text;
        return Hashing.toHex(Hashing.sha256("send-v1:" + body + ":" + replyTo + ":" + plan.reuse()
                + ":" + plan.assetIds() + ":" + forwarded + ":" + story));
    }

    private Sent replaySend(NexoraPrincipal actor, UUID conversationId, ParticipantEntity self,
                            String fingerprint, List<MessageEntity> prior) {
        if (prior.size() != 1) {
            throw receiptConflict();
        }
        MessageEntity message = prior.getFirst();
        if (!fingerprint.equals(message.getSendFingerprint()) || message.getSendDelivered() == null
                || message.isDeletedForEveryone() || message.getEditedAt() != null
                || message.getCreatedAt().isBefore(self.getJoinedAt())
                || !hidden.hiddenAmong(actor.userId(), List.of(new HiddenMessageStore.MessageKey(
                        conversationId, message.getId()))).isEmpty()) {
            throw receiptConflict();
        }
        List<MessageView> rendered = projector.projectMessages(actor, conversationId, List.of(message), Set.of());
        if (rendered.isEmpty()) {
            throw receiptConflict();
        }
        return new Sent(rendered.getFirst(), message.getSendDelivered(), message.getSendRequestId());
    }

    private static NexoraException receiptConflict() {
        return new NexoraException(ErrorCode.CONFLICT,
                "This message reference already exists. Review the conversation before sending again.");
    }

    // ------------------------------------------------------------------ forward

    /** Most conversations one forward may reach. A forward to more is a broadcast, which is what groups are for. */
    public static final int MAX_FORWARD_TARGETS = 5;

    /**
     * Forwards one message into up to {@link #MAX_FORWARD_TARGETS} conversations.
     *
     * <h2>What may be forwarded</h2>
     * Only a message the caller can read right now: they are a current participant of its conversation, it was
     * sent after they joined, it is not unsent, not hidden by them, and not a system line. Anything else is
     * {@code MESSAGE_NOT_FOUND}, the same answer as a message that does not exist.
     *
     * <h2>Each target is an ordinary send</h2>
     * Through the same write path, so each target independently applies membership, blocks in either direction,
     * message requests and declines, the per-conversation brake and the {@code MESSAGE_SEND} rate limit — every
     * target consumes one send. Targets run in their own transactions and are reported individually, so one
     * blocked target does not stop the rest and the caller learns which ones were refused. A refused target
     * reports the same error code a send there would have, and nothing more.
     *
     * <h2>Attachments are referenced, not copied</h2>
     * The forward points at the original's assets. Their signed URLs are minted for whoever reads the forward,
     * which is what forwarding means; the original sender's unsend removes the original's copy but does not reach
     * into forwards, as on every messenger.
     *
     * @throws NexoraException {@code CONVERSATION_NOT_FOUND} / {@code MESSAGE_NOT_FOUND} for the source,
     *         {@code VALIDATION_FAILED} for an empty, duplicate-only or over-long target list
     */
    public ForwardResult forward(NexoraPrincipal actor, UUID sourceConversationId, UUID messageId,
                                 List<UUID> targetConversationIds) {
        List<UUID> targets = targetConversationIds == null
                ? List.of()
                : targetConversationIds.stream().filter(java.util.Objects::nonNull).distinct().toList();
        if (targets.isEmpty()) {
            throw NexoraException.validation("conversationIds", "REQUIRED", "Choose where to forward it.");
        }
        if (targets.size() > MAX_FORWARD_TARGETS) {
            throw NexoraException.validation("conversationIds", "TOO_MANY",
                    "Forward to up to %d conversations at a time.".formatted(MAX_FORWARD_TARGETS));
        }

        ForwardSource source = readOnly.execute(status -> resolveForwardSource(actor, sourceConversationId,
                messageId));
        if (source.legacyAsset() != null) {
            perTarget.executeWithoutResult(status -> attachments.backfillLegacy(sourceConversationId,
                    source.messageId(), source.legacyAsset()));
        }

        List<ForwardResult.Item> items = new java.util.ArrayList<>(targets.size());
        for (UUID target : targets) {
            try {
                Sent sent = perTarget.execute(status -> deliver(actor, target, source.body(), null,
                        AttachmentPlan.reuse(source.assetIds()), null, source.messageId()));
                items.add(ForwardResult.Item.sent(target, sent));
            } catch (NexoraException e) {
                log.debug("Forward of {} to {} refused: {}", messageId, target, e.code());
                items.add(ForwardResult.Item.refused(target, e.code().name()));
            }
        }
        log.info("Message {} forwarded by {} to {} of {} conversation(s)", messageId, actor.userId(),
                items.stream().filter(ForwardResult.Item::sent).count(), items.size());
        return new ForwardResult(List.copyOf(items));
    }

    private ForwardSource resolveForwardSource(NexoraPrincipal actor, UUID conversationId, UUID messageId) {
        ParticipantEntity self = membership.require(actor, conversationId);
        MessageEntity message = messages.findInConversation(conversationId, messageId)
                .filter(candidate -> candidate.isVisibleToMemberJoinedAt(self.getJoinedAt()))
                .filter(candidate -> !candidate.isDeletedForEveryone() && !candidate.isSystem())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND));
        if (hidden.hiddenIn(conversationId, actor.userId(), ConversationProjector.hiddenScanLimit())
                .contains(messageId)) {
            throw NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND);
        }
        List<UUID> rows = attachments.byMessages(conversationId, List.of(messageId)).get(messageId);
        if (rows != null) {
            return new ForwardSource(message.getId(), normalise(message.getBody()), List.copyOf(rows), null);
        }
        UUID legacy = message.getMediaAssetId();
        return new ForwardSource(message.getId(), normalise(message.getBody()),
                legacy == null ? List.of() : List.of(legacy), legacy);
    }

    /** @param legacyAsset set when the source predates attachment rows and needs one written for it */
    private record ForwardSource(UUID messageId, String body, List<UUID> assetIds, UUID legacyAsset) {
    }

    /**
     * @param items one per requested target, in the order they were given
     */
    public record ForwardResult(List<Item> items) {

        /**
         * @param sent      whether a message was written into this conversation
         * @param message   the new message as the forwarder sees it, when sent
         * @param delivered as on a send: false when it went into a message request. Not something to show the
         *                  forwarder as "filtered" — see {@link Sent}
         * @param errorCode the refusal a send there would have produced, when not sent
         */
        public record Item(UUID conversationId, boolean sent, MessageView message, boolean delivered,
                           UUID requestId, String errorCode) {
            static Item sent(UUID conversationId, Sent sent) {
                return new Item(conversationId, true, sent.message(), sent.delivered(), sent.requestId(), null);
            }

            static Item refused(UUID conversationId, String code) {
                return new Item(conversationId, false, null, false, null, code);
            }
        }
    }

    // ------------------------------------------------------------------ search

    private static final String SEARCH_ENDPOINT = "messaging.search";
    private static final int SEARCH_QUERY_MAX = 200;

    /**
     * Searches the caller's own messages, newest first.
     *
     * <p>Only what the caller could scroll to: conversations they are currently in, messages from after they
     * joined, nothing unsent or hidden by them, and nothing in a message request they have not accepted — the
     * whole predicate is in {@link com.nexora.messaging.infrastructure.MessageSearchStore}. Messages from an
     * account they have blocked or that has blocked them are dropped too. Rate limited separately from history,
     * because a full-text query across every conversation is the most expensive read messaging has.
     *
     * @param conversationId restrict to one conversation; a conversation the caller is not in is
     *                       {@code CONVERSATION_NOT_FOUND}, like every other read of it
     * @throws NexoraException {@code VALIDATION_FAILED} for an empty or over-long query, {@code INVALID_CURSOR},
     *         {@code RATE_LIMITED}
     */
    // Current receipt/block projection must not depend on a lagging replica.
    @Transactional
    public com.nexora.platform.pagination.Page<MessageView> search(NexoraPrincipal actor, String rawQuery,
                                                                   UUID conversationId, String cursor,
                                                                   int limit) {
        String query = rawQuery == null ? "" : rawQuery.strip();
        if (query.isEmpty()) {
            throw NexoraException.validation("q", "REQUIRED", "Type something to search for.");
        }
        if (query.codePointCount(0, query.length()) > SEARCH_QUERY_MAX) {
            throw NexoraException.validation("q", "TOO_LONG",
                    "Searches can be up to %d characters.".formatted(SEARCH_QUERY_MAX));
        }
        rateLimiter.consumeOrThrow(RateLimitPolicy.MESSAGE_SEARCH, RateLimiter.userKey(actor.userId()));
        if (conversationId != null) {
            membership.require(actor, conversationId);
        }

        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash(query, conversationId);
        Optional<com.nexora.platform.pagination.Cursor> after =
                cursors.decode(cursor, actor.userId(), SEARCH_ENDPOINT, filter);

        List<com.nexora.messaging.infrastructure.MessageSearchStore.Hit> fetched = search.search(actor.userId(),
                query, conversationId,
                after.map(c -> com.nexora.platform.pagination.CursorKeys.instant(c.sortKey())).orElse(null),
                after.map(com.nexora.platform.pagination.Cursor::lastId).orElse(null),
                capped + 1);
        boolean more = fetched.size() > capped;
        List<com.nexora.messaging.infrastructure.MessageSearchStore.Hit> page =
                more ? fetched.subList(0, capped) : fetched;
        String next = null;
        if (more) {
            var last = page.get(page.size() - 1);
            next = cursors.encode(new com.nexora.platform.pagination.Cursor(last.sentAt().toString(),
                    last.messageId(), actor.userId(), SEARCH_ENDPOINT, filter, clock.instant()));
        }
        if (page.isEmpty()) {
            return com.nexora.platform.pagination.Page.of(List.of(), next);
        }

        // Load and project per conversation — a page touches a handful of conversations, and the projector's
        // batched reads are per conversation — then restore the hit order.
        Map<UUID, List<UUID>> idsByConversation = new java.util.LinkedHashMap<>();
        page.forEach(hit -> idsByConversation.computeIfAbsent(hit.conversationId(), id -> new java.util.ArrayList<>())
                .add(hit.messageId()));
        Map<UUID, MessageEntity> loaded = new java.util.HashMap<>();
        idsByConversation.forEach((conversation, ids) ->
                messages.findAllInConversation(conversation, ids).forEach(m -> loaded.put(m.getId(), m)));

        Set<UUID> senders = new java.util.LinkedHashSet<>();
        loaded.values().forEach(message -> senders.add(message.getSenderId()));
        senders.remove(actor.userId());
        Set<UUID> blocked = senders.isEmpty() ? Set.of() : socialGraph.blockedAmong(actor.userId(), senders);

        Map<UUID, MessageView> views = new java.util.HashMap<>();
        idsByConversation.forEach((conversation, ids) -> {
            List<MessageEntity> visible = ids.stream()
                    .map(loaded::get)
                    .filter(java.util.Objects::nonNull)
                    .filter(message -> !blocked.contains(message.getSenderId()))
                    .toList();
            Set<UUID> hiddenIds = hidden.hiddenIn(conversation, actor.userId(),
                    ConversationProjector.hiddenScanLimit());
            projector.projectMessages(actor, conversation, visible, hiddenIds)
                    .forEach(view -> views.put(view.id(), view));
        });
        List<MessageView> ordered = page.stream()
                .map(hit -> views.get(hit.messageId()))
                .filter(java.util.Objects::nonNull)
                .toList();
        return com.nexora.platform.pagination.Page.of(ordered, next);
    }

    /**
     * Decides whether this message is deliverable, creating a request row if not.
     *
     * <p>Only direct conversations are gated. A group is gated at add time by {@code WHO_CAN_ADD_TO_GROUP}: once
     * somebody is in a group, messages to that group are not individually filtered, because a group where half the
     * members silently do not receive half the messages is not a conversation.
     */
    Deliverability resolveDeliverability(NexoraPrincipal actor, ConversationEntity conversation,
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
        // Restrict and interaction limits, before the ordinary request rows: both route the sender's messages to the
        // recipient's requests even in a conversation that was already flowing. See shieldedDeliverability.
        UUID other = recipientIds.size() == 1 ? recipientIds.get(0) : null;
        if (other != null) {
            Deliverability shielded = shieldedDeliverability(senderId, other, conversation, onConversation, now);
            if (shielded != null) {
                return shielded;
            }
        }
        // The mirror image: when the SENDER restricts or limits the other party, a pending row addressed to the
        // sender exists only because of that shield. It must not gate the sender's own replies — otherwise
        // restricting somebody would silently stop your messages reaching them, which they could notice.
        boolean senderShields = other != null && (socialGraph.restricts(senderId, other)
                || interactionLimits.limits(senderId, other,
                        com.nexora.socialgraph.api.InteractionLimits.Surface.MESSAGES));

        for (MessageRequestEntity request : onConversation) {
            if (request.getState() == MessageRequestState.PENDING
                    && !(senderShields && request.getRecipientId().equals(senderId))) {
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
     * Routing for a sender the recipient restricts, or whose messages the recipient's interaction limits cover.
     *
     * <ul>
     *   <li><b>Restricted:</b> always to requests. An accepted request addressed to the recipient is reopened; with
     *       no such row one is opened, even in a conversation that had been flowing without one. So restricting
     *       somebody moves their messages out of the inbox, as the control promises, and they are not told —
     *       their send succeeds exactly as before.</li>
     *   <li><b>Limited:</b> to requests unless the recipient has already accepted this conversation. A limit is a
     *       temporary shield against strangers and new followers piling in, not a way to cut off a conversation the
     *       owner chose to have.</li>
     * </ul>
     *
     * <p>A pending row stays pending after the restriction or limit ends; the owner accepts it from requests like
     * any other. The sender learns nothing either way.
     *
     * @return the routing, or null when neither control applies
     */
    private Deliverability shieldedDeliverability(UUID senderId, UUID recipientId, ConversationEntity conversation,
                                                  List<MessageRequestEntity> onConversation, Instant now) {
        boolean restricted = socialGraph.restricts(recipientId, senderId);
        boolean limited = !restricted && interactionLimits.limits(recipientId, senderId,
                com.nexora.socialgraph.api.InteractionLimits.Surface.MESSAGES);
        if (!restricted && !limited) {
            return null;
        }
        MessageRequestEntity addressedToRecipient = onConversation.stream()
                .filter(request -> request.getRecipientId().equals(recipientId))
                .findFirst()
                .orElse(null);
        if (addressedToRecipient != null) {
            if (addressedToRecipient.getState() == MessageRequestState.PENDING) {
                return new Deliverability(false, addressedToRecipient.getId());
            }
            if (addressedToRecipient.getState() == MessageRequestState.ACCEPTED) {
                if (limited) {
                    return new Deliverability(true, addressedToRecipient.getId());
                }
                addressedToRecipient.reopen();
                requests.save(addressedToRecipient);
                log.info("Message request {} reopened: the recipient restricts the sender",
                        addressedToRecipient.getId());
                return new Deliverability(false, addressedToRecipient.getId());
            }
        }
        if (limited && onConversation.stream().anyMatch(r -> r.getState() == MessageRequestState.ACCEPTED)) {
            return new Deliverability(true, null);
        }
        MessageRequestEntity request = MessageRequestEntity.pending(
                Uuid7.generate(), conversation.getId(), senderId, recipientId, now);
        requests.save(request);
        log.info("Message request {} opened by {}: {} → {}", request.getId(),
                restricted ? "restriction" : "interaction limits", senderId, recipientId);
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
    // Current receipt/block projection must not depend on a lagging replica.
    @Transactional
    public List<MessageView> history(NexoraPrincipal actor, UUID conversationId, Instant before,
                                    int limit) {
        ParticipantEntity self = membership.require(actor, conversationId);
        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());

        List<MessageEntity> page = messages.findHistory(conversationId, self.getJoinedAt(), before,
                Limit.of(capped));
        Set<UUID> hiddenIds = hidden.hiddenIn(conversationId, actor.userId(),
                ConversationProjector.hiddenScanLimit());

        List<MessageEntity> visible = page.stream()
                .filter(message -> !hiddenIds.contains(message.getId()))
                .toList();

        return projector.projectMessages(actor, conversationId, visible, hiddenIds);
    }

    private static final String HISTORY_ENDPOINT = "messaging.history";
    private static final String MEDIA_ENDPOINT = "messaging.media";

    /**
     * Cursor-based counterpart to the legacy timestamp history, with exact hidden exclusion
     * and an independent last-mile membership and visibility check.
     */
    // Current receipt/block projection must not depend on a lagging replica.
    @Transactional
    public com.nexora.platform.pagination.Page<MessageView> historyPage(NexoraPrincipal actor,
            UUID conversationId, String encodedCursor, int limit) {
        return projectedHistoryPage(actor, conversationId, encodedCursor, limit, HISTORY_ENDPOINT, false);
    }

    /** Attachment-bearing messages from one bounded, currently projected history window. */
    @Transactional
    public com.nexora.platform.pagination.Page<MessageView> mediaPage(NexoraPrincipal actor,
            UUID conversationId, String encodedCursor, int limit) {
        return projectedHistoryPage(actor, conversationId, encodedCursor, limit, MEDIA_ENDPOINT, true);
    }

    private com.nexora.platform.pagination.Page<MessageView> projectedHistoryPage(NexoraPrincipal actor,
            UUID conversationId, String encodedCursor, int limit, String endpoint, boolean mediaOnly) {
        ParticipantEntity self = membership.require(actor, conversationId);
        int capped = Math.min(Math.max(limit, 1), limits().pageSizeMax());
        Instant joinedAt = self.getJoinedAt();
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash(conversationId, joinedAt);
        var after = cursors.decode(encodedCursor, actor.userId(), endpoint, filter);
        List<MessageEntity> fetched = after.isEmpty()
                ? messages.findVisibleHistoryFirst(conversationId, actor.userId(), joinedAt, capped + 1)
                : messages.findVisibleHistoryAfter(conversationId, actor.userId(), joinedAt,
                        com.nexora.platform.pagination.CursorKeys.instant(after.get().sortKey()),
                        after.get().lastId(), capped + 1);
        boolean more = fetched.size() > capped;
        List<MessageEntity> rows = more ? fetched.subList(0, capped) : fetched;
        // The exact hidden check also covers nested replies. It does not need the legacy bounded hidden scan.
        List<MessageView> items = projector.projectMessages(actor, conversationId, rows, Set.of());
        if (!items.stream().map(MessageView::id).toList().equals(rows.stream().map(MessageEntity::getId).toList())) {
            // Do not encode an unprojected row or assert end-of-history on an inconsistent read.
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        String next = null;
        if (more) {
            MessageEntity last = rows.getLast();
            next = cursors.encode(new com.nexora.platform.pagination.Cursor(last.getCreatedAt().toString(),
                    last.getId(), actor.userId(), endpoint, filter, clock.instant()));
        }
        if (mediaOnly) {
            // The source cursor may advance over an authorized text-only window. Never return
            // a reply preview as a second attachment occurrence, or infer exhaustion from item count.
            items = items.stream().filter(item -> !item.attachments().isEmpty()).toList();
        }
        return com.nexora.platform.pagination.Page.of(items, next);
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
    // Current receipt/block projection must not depend on a lagging replica.
    @Transactional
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
        if (!message.withinDeleteWindow(now, limits().messageDeleteWindow())) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }

        UUID attachedMedia = message.getMediaAssetId();
        List<UUID> attachedAssets = attachments.byMessages(conversationId, List.of(messageId))
                .getOrDefault(messageId, attachedMedia == null ? List.of() : List.of(attachedMedia));
        message.deleteForEveryone(now);
        messages.save(message);
        // An unsent message stops counting as unread for everybody else; their badge may drop.
        com.nexora.platform.cache.UnreadCounts.evictQuietly(cache,
                com.nexora.platform.cache.UnreadCounts.CONVERSATIONS,
                participants.findActiveMembers(conversationId).stream()
                        .map(ParticipantEntity::getUserId)
                        .filter(id -> !id.equals(actor.userId()))
                        .toList());
        // The attachment rows go with the body: an unsend that left them would leave the content one query away.
        attachments.deleteForMessage(conversationId, messageId);

        if (!attachedAssets.isEmpty()) {
            // Releases the assets so the orphan reaper collects them — except any a forward still shows. Detaching
            // those would let the reaper delete bytes another conversation is displaying, so they stay attached
            // (to whichever message first claimed them), and nothing about them is readable through this one.
            //
            // Released by asset id rather than by this message's id: a forward never claims its assets, so when
            // the last message showing one is a forward, the asset is still attached to the original — which may
            // have been unsent already. Releasing by message id would reach nothing and leak the asset for ever.
            // Inside this transaction, so a rollback does not detach media from a message that still has it.
            Set<UUID> stillShown = attachments.referencedElsewhere(attachedAssets, messageId);
            List<UUID> releasable = attachedAssets.stream().filter(id -> !stillShown.contains(id)).toList();
            if (!releasable.isEmpty()) {
                media.detachAssets(MediaAccess.AttachmentTarget.MESSAGE, releasable);
            }
        }

        conversations.clearTailIfCurrent(conversationId, messageId);

        // After the early return for an already-unsent message, so a retry does not announce twice.
        events.publish(new MessagingEvents.MessageDeleted(null, messageId, conversationId, actor.userId(),
                MessagingEvents.DeleteScope.EVERYONE, now));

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

        Instant now = clock.instant();
        if (hidden.hide(conversationId, message.getId(), actor.userId(), now) > 0) {
            // Only on the first hide; the insert is DO NOTHING on conflict. SELF concerns the actor alone.
            events.publish(new MessagingEvents.MessageDeleted(null, message.getId(), conversationId,
                    actor.userId(), MessagingEvents.DeleteScope.SELF, now));
        }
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
        if (LinearScanner.codePointLength(text) > limits().messageBodyMaxChars()) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "Messages can be up to %d characters.".formatted(limits().messageBodyMaxChars()));
        }
        linkGuard.check(text, "message", actor.userId());

        Instant now = clock.instant();
        if (!message.withinDeleteWindow(now, limits().messageDeleteWindow())) {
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
    record Deliverability(boolean deliverable, UUID requestId) {
    }

    /**
     * @param message     the stored message as its sender sees it
     * @param delivered   whether it was announced. Surfaced to the <b>recipient's</b> client on acceptance, never
     *                    to the sender as "you were filtered"
     * @param requestId   the gating request, when there is one
     */
    public record Sent(MessageView message, boolean delivered, UUID requestId) {
    }

    /** The limits in effect now, runtime overrides applied ({@code PUT /api/v1/admin/config}). */
    private NexoraProperties.Limits limits() {
        return effectiveLimits.current();
    }
}
