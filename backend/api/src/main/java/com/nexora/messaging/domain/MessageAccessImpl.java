package com.nexora.messaging.domain;

import com.nexora.messaging.api.MessageAccess;
import com.nexora.messaging.api.MessagingEvents;
import com.nexora.messaging.infrastructure.ConversationReportRepository;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * The {@code messaging} module's outward read surface.
 *
 * <p>Deliberately dependent on repositories only, never on {@link MessageService} or {@link ConversationProjector}.
 * That is not tidiness: {@code moderation} reaches this port, and a chain from here into the projector — which
 * depends on {@code ReactionService}, which depends on {@link MessageReactableTarget} — would close a bean cycle.
 * The same cycle was found and fixed once already on {@code PostAccess}, and the fix was the same shape: a port that
 * serves one consumer must not be routed through the rendering path that serves another.
 */
@Service
public class MessageAccessImpl implements MessageAccess {

    private static final Logger log = LoggerFactory.getLogger(MessageAccessImpl.class);

    private final MessageRepository messages;
    private final ParticipantRepository participants;
    private final ConversationRepository conversations;
    private final ConversationReportRepository reports;
    /** Platform, not a module: adds no edge that could close the cycle the class comment describes. */
    private final DomainEventPublisher events;
    private final Clock clock;

    public MessageAccessImpl(MessageRepository messages,
                             ParticipantRepository participants,
                             ConversationRepository conversations,
                             ConversationReportRepository reports,
                             DomainEventPublisher events,
                             Clock clock) {
        this.messages = messages;
        this.participants = participants;
        this.conversations = conversations;
        this.reports = reports;
        this.events = events;
        this.clock = clock;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<MessageFacts> resolveForReader(NexoraPrincipal actor, UUID messageId) {
        if (actor == null || actor.isAnonymous() || messageId == null) {
            return Optional.empty();
        }
        return messages.findByIdAcrossPartitions(messageId)
                .filter(message -> !message.isDeletedForEveryone())
                .flatMap(message -> participants
                        .findActive(message.getConversationId(), actor.userId())
                        .filter(self -> message.isVisibleToMemberJoinedAt(self.getJoinedAt()))
                        .map(self -> {
                            boolean group = conversations.findById(message.getConversationId())
                                    .map(ConversationEntity::isGroup)
                                    .orElse(false);
                            return new MessageFacts(
                                    message.getId(),
                                    message.getConversationId(),
                                    message.getSenderId(),
                                    message.getKind().name(),
                                    group,
                                    message.getCreatedAt());
                        }));
    }

    @Override
    @Transactional
    public Optional<UUID> openEvidenceWindow(NexoraPrincipal reporter, UUID messageId, String reason,
                                             String detail) {
        Optional<MessageFacts> resolved = resolveForReader(reporter, messageId);
        if (resolved.isEmpty()) {
            // The reporter cannot see the message, so there is nothing to evidence. The caller has already turned
            // that into a 404; returning empty keeps this from being a second, differently-shaped refusal.
            return Optional.empty();
        }
        MessageFacts facts = resolved.get();

        // One window per reporter per conversation. See the port's contract: repeated reports must not repeatedly
        // widen staff access to somebody's private conversation.
        if (reports.existsForReporter(facts.conversationId(), reporter.userId())) {
            return reports.findByReporter(reporter.userId(), Limit.of(50)).stream()
                    .filter(existing -> existing.getConversationId().equals(facts.conversationId()))
                    .findFirst()
                    .map(ConversationReportEntity::getId);
        }

        Instant firstMessageAt = messages.findFirstMessageAt(facts.conversationId());

        ConversationReportEntity report = ConversationReportEntity.open(
                Uuid7.generate(),
                facts.conversationId(),
                reporter.userId(),
                facts.senderId(),
                messageId,
                reason,
                detail,
                facts.sentAt(),
                firstMessageAt,
                clock.instant());
        reports.save(report);

        // Only for a newly opened window (the existing-window branch above returns first). Bounds and ids only:
        // the reason and the reporter's free-text detail stay on the report row.
        events.publish(new MessagingEvents.ConversationReported(
                null, report.getId(), report.getConversationId(), reporter.userId(), messageId,
                report.getEvidenceFrom(), report.getEvidenceTo(), report.getCreatedAt()));

        log.info("Evidence window {} opened on conversation {} by reporter {}: {} .. {} capped at {}",
                report.getId(), facts.conversationId(), reporter.userId(),
                report.getEvidenceFrom(), report.getEvidenceTo(), report.getMessageCap());
        return Optional.of(report.getId());
    }

    /**
     * {@inheritDoc}
     *
     * <p>Reads the window from the report row. There is no parameter through which a caller could widen it, which is
     * the whole reason this method takes a report id — see {@link MessageAccess#evidenceFor}.
     */
    @Override
    @Transactional(readOnly = true)
    public List<EvidenceMessage> evidenceFor(UUID conversationReportId) {
        Optional<ConversationReportEntity> found = reports.findById(conversationReportId);
        if (found.isEmpty()) {
            // Empty rather than an error: a guessed report id must yield nothing rather than a response that
            // distinguishes "no such report" from "a report you may not read".
            log.debug("Evidence requested for unknown report {}", conversationReportId);
            return List.of();
        }
        ConversationReportEntity report = found.get();

        List<MessageEntity> window = messages.findEvidenceWindow(
                report.getConversationId(),
                report.getEvidenceFrom(),
                report.getEvidenceTo(),
                Limit.of(report.getMessageCap()));

        UUID subject = report.getReportedUserId();
        List<EvidenceMessage> evidence = window.stream()
                .map(message -> new EvidenceMessage(
                        message.getId(),
                        message.getSenderId(),
                        subject != null && subject.equals(message.getSenderId()),
                        message.getKind().name(),
                        // Null for a message unsent after the report was filed. The row is still returned, flagged,
                        // rather than dropped: letting the reported party erase the evidence by unsending would
                        // make reporting harassment useless, and a reviewer needs to see that something was there.
                        message.getBody(),
                        message.isDeletedForEveryone(),
                        message.getCreatedAt()))
                .toList();

        log.info("Evidence window for report {} returned {} message(s) from conversation {}",
                conversationReportId, evidence.size(), report.getConversationId());
        return evidence;
    }
}
