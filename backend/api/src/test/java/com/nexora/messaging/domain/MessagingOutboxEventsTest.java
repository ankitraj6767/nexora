package com.nexora.messaging.domain;

import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.MessagingEvents;
import com.nexora.messaging.infrastructure.ConversationReportRepository;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.HiddenMessageStore;
import com.nexora.messaging.infrastructure.MessageAttachmentStore;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.MessageRequestRepository;
import com.nexora.messaging.infrastructure.MessageSearchStore;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.PresenceStore;
import com.nexora.messaging.infrastructure.ReceiptStore;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.PlatformTransactionManager;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The messaging events catalogued in {@code EVENT_CATALOG.md} §2.6 are appended to the outbox where the state
 * changes — once per effective change, never for a disclosure a setting withheld, and never with content.
 */
@DisplayName("messaging: catalogued events reach the outbox")
class MessagingOutboxEventsTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    private final UUID reader = Uuid7.generate();
    private final UUID sender = Uuid7.generate();
    private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
    private final MessageRepository messages = Mockito.mock(MessageRepository.class);
    private final ParticipantRepository participants = Mockito.mock(ParticipantRepository.class);
    private final ConversationMembership membership = Mockito.mock(ConversationMembership.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }

    private <T extends DomainEvent> T published(Class<T> type) {
        ArgumentCaptor<DomainEvent> captor = ArgumentCaptor.forClass(DomainEvent.class);
        verify(events).publish(captor.capture());
        assertThat(captor.getValue()).isInstanceOf(type);
        return type.cast(captor.getValue());
    }

    private MessageEntity message(UUID conversationId) {
        MessageEntity message = Mockito.mock(MessageEntity.class);
        UUID id = Uuid7.generate();
        when(message.getId()).thenReturn(id);
        when(message.getConversationId()).thenReturn(conversationId);
        when(message.getSenderId()).thenReturn(sender);
        when(message.getCreatedAt()).thenReturn(NOW.minusSeconds(30));
        when(message.isVisibleToMemberJoinedAt(any())).thenReturn(true);
        when(messages.findInConversation(conversationId, id)).thenReturn(Optional.of(message));
        return message;
    }

    @Nested
    @DisplayName("receipts")
    class Receipts {

        private final ReceiptStore receipts = Mockito.mock(ReceiptStore.class);
        private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
        private final ReceiptService service = new ReceiptService(receipts, participants, messages, membership,
                privacy, CLOCK, socialGraph, events, Mockito.mock(HiddenMessageStore.class));
        private final ConversationEntity group = ConversationEntity.group(Uuid7.generate(), "g", sender, NOW);

        private void receiptsSetting(boolean on) {
            PrivacySettings settings = Mockito.mock(PrivacySettings.class);
            when(settings.flag(PrivacySetting.READ_RECEIPTS)).thenReturn(on);
            when(privacy.settingsOf(reader)).thenReturn(settings);
            when(membership.requireWithConversationForUpdate(any(), eq(group.getId()))).thenReturn(
                    new ConversationMembership.Resolved(group, ParticipantEntity.member(group.getId(), reader, NOW.minusSeconds(60))));
        }

        @Test
        @DisplayName("marking read with receipts shared publishes MessageRead with ids and a count")
        void readPublishes() {
            receiptsSetting(true);
            MessageEntity through = message(group.getId());
            when(receipts.markReadThrough(group.getId(), reader, NOW.minusSeconds(60), through.getCreatedAt())).thenReturn(4);

            assertThat(service.markRead(principal(reader), group.getId(), through.getId())).isEqualTo(4);

            MessagingEvents.MessageRead event = published(MessagingEvents.MessageRead.class);
            assertThat(event.eventType()).isEqualTo("messaging.MessageRead");
            assertThat(event.messageId()).isEqualTo(through.getId());
            assertThat(event.conversationId()).isEqualTo(group.getId());
            assertThat(event.readerId()).isEqualTo(reader);
            assertThat(event.markedRead()).isEqualTo(4);
            assertThat(event.group()).isTrue();
            assertThat(event.schemaVersion()).isEqualTo(1);
        }

        @Test
        @DisplayName("with READ_RECEIPTS off the marker advances and nothing is published")
        void readWithReceiptsOffPublishesNothing() {
            receiptsSetting(false);
            MessageEntity through = message(group.getId());

            assertThat(service.markRead(principal(reader), group.getId(), through.getId())).isZero();
            verify(events, never()).publish(any());
        }

        @Test
        @DisplayName("re-reading an already-read page writes no receipt and publishes nothing")
        void rereadPublishesNothing() {
            receiptsSetting(true);
            MessageEntity through = message(group.getId());
            when(receipts.markReadThrough(any(), any(), any(), any())).thenReturn(0);

            service.markRead(principal(reader), group.getId(), through.getId());
            verify(events, never()).publish(any());
        }

        @Test
        @DisplayName("the first delivery ack publishes MessageDelivered; a repeated ack does not")
        void deliveredOnce() {
            receiptsSetting(true);
            UUID messageId = message(group.getId()).getId();
            UUID groupId = group.getId();
            when(receipts.record(eq(groupId), eq(messageId), eq(reader), anyString(), any()))
                    .thenReturn(1).thenReturn(0);

            service.markDelivered(principal(reader), groupId, messageId);
            service.markDelivered(principal(reader), groupId, messageId);

            MessagingEvents.MessageDelivered event = published(MessagingEvents.MessageDelivered.class);
            assertThat(event.eventType()).isEqualTo("messaging.MessageDelivered");
            assertThat(event.messageId()).isEqualTo(messageId);
            assertThat(event.recipientId()).isEqualTo(reader);
            assertThat(event.aggregateId()).as("ordered with the MessageSent for the same message")
                    .isEqualTo(messageId);
        }
    }

    @Nested
    @DisplayName("deletes")
    class Deletes {

        private final HiddenMessageStore hidden = Mockito.mock(HiddenMessageStore.class);
        private final MessageAttachmentStore attachments = Mockito.mock(MessageAttachmentStore.class);
        private final EffectiveLimits effectiveLimits = Mockito.mock(EffectiveLimits.class);
        private final UUID conversationId = Uuid7.generate();

        @SuppressWarnings("unchecked")
        private final MessageService service = new MessageService(messages,
                Mockito.mock(ConversationRepository.class), participants, Mockito.mock(MessageRequestRepository.class),
                membership, Mockito.mock(ConversationProjector.class), hidden, Mockito.mock(PresenceStore.class),
                Mockito.mock(MediaAccess.class), privacy, Mockito.mock(SocialGraph.class),
                Mockito.mock(RateLimiter.class), events, CLOCK, PropertiesFixture.defaults(), effectiveLimits,
                attachments, Mockito.mock(MessageSearchStore.class),
                Mockito.mock(com.nexora.media.api.AttachmentLimits.class), Mockito.mock(SignedCursor.class),
                Mockito.mock(PlatformTransactionManager.class), Mockito.mock(LinkGuard.class),
                Mockito.mock(ObjectProvider.class), Mockito.mock(InteractionLimits.class));

        Deletes() {
            when(effectiveLimits.current()).thenReturn(PropertiesFixture.defaults().limits());
            when(membership.require(any(), eq(conversationId)))
                    .thenReturn(ParticipantEntity.member(conversationId, sender, NOW.minusSeconds(3600)));
            when(attachments.byMessages(any(), any())).thenReturn(Map.of());
        }

        @Test
        @DisplayName("unsending publishes MessageDeleted(EVERYONE); retrying an unsent message publishes nothing")
        void unsendPublishesOnce() {
            MessageEntity message = message(conversationId);
            when(message.isDeletedForEveryone()).thenReturn(false).thenReturn(true);
            when(message.withinDeleteWindow(any(), any())).thenReturn(true);

            service.deleteForEveryone(principal(sender), conversationId, message.getId());
            service.deleteForEveryone(principal(sender), conversationId, message.getId());

            MessagingEvents.MessageDeleted event = published(MessagingEvents.MessageDeleted.class);
            assertThat(event.scope()).isEqualTo(MessagingEvents.DeleteScope.EVERYONE);
            assertThat(event.messageId()).isEqualTo(message.getId());
            assertThat(event.conversationId()).isEqualTo(conversationId);
            assertThat(event.deletedBy()).isEqualTo(sender);
        }

        @Test
        @DisplayName("hiding for self publishes MessageDeleted(SELF) on the first hide only")
        void hidePublishesOnce() {
            UUID messageId = message(conversationId).getId();
            when(hidden.hide(eq(conversationId), eq(messageId), eq(sender), any())).thenReturn(1).thenReturn(0);

            service.deleteForSelf(principal(sender), conversationId, messageId);
            service.deleteForSelf(principal(sender), conversationId, messageId);

            MessagingEvents.MessageDeleted event = published(MessagingEvents.MessageDeleted.class);
            assertThat(event.scope()).isEqualTo(MessagingEvents.DeleteScope.SELF);
            assertThat(event.deletedBy()).isEqualTo(sender);
        }
    }

    @Nested
    @DisplayName("reports")
    class Reports {

        private final ConversationReportRepository reports = Mockito.mock(ConversationReportRepository.class);
        private final ConversationRepository conversations = Mockito.mock(ConversationRepository.class);
        private final MessageAccessImpl access = new MessageAccessImpl(messages, participants, conversations,
                reports, events, CLOCK);

        @Test
        @DisplayName("opening an evidence window publishes ConversationReported with bounds, not reason or detail")
        void reportPublishesOnce() {
            UUID conversationId = Uuid7.generate();
            MessageEntity message = message(conversationId);
            when(message.getKind()).thenReturn(MessageEntity.Kind.TEXT);
            when(messages.findByIdAcrossPartitions(message.getId())).thenReturn(Optional.of(message));
            when(participants.findActive(conversationId, reader))
                    .thenReturn(Optional.of(ParticipantEntity.member(conversationId, reader, NOW.minusSeconds(3600))));
            when(conversations.findById(conversationId)).thenReturn(Optional.empty());
            when(reports.existsForReporter(conversationId, reader)).thenReturn(false);

            Optional<UUID> reportId = access.openEvidenceWindow(principal(reader), message.getId(),
                    "HARASSMENT", "free text that must not travel");

            MessagingEvents.ConversationReported event = published(MessagingEvents.ConversationReported.class);
            assertThat(reportId).contains(event.conversationReportId());
            assertThat(event.conversationId()).isEqualTo(conversationId);
            assertThat(event.reporterId()).isEqualTo(reader);
            assertThat(event.anchorMessageId()).isEqualTo(message.getId());
            assertThat(event.evidenceTo()).isAfter(event.evidenceFrom());
            assertThat(event.toString()).doesNotContain("free text", "HARASSMENT");

            // A repeat report reuses the window and announces nothing more.
            when(reports.existsForReporter(conversationId, reader)).thenReturn(true);
            when(reports.findByReporter(eq(reader), any())).thenReturn(List.of());
            access.openEvidenceWindow(principal(reader), message.getId(), "HARASSMENT", null);
            verify(events).publish(any());
        }
    }
}
