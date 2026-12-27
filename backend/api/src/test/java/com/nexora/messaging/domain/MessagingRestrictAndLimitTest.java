package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.MessageRequestState;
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
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.Relationship;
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
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Restrict and interaction limits in messaging: the shielded person's messages go to requests, and a restricted
 * account sees neither the restrictor's read receipts nor their online status — none of which they can tell apart
 * from ordinary settings.
 */
@DisplayName("messaging: restrict and interaction limits")
class MessagingRestrictAndLimitTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");

    private final UUID restrictor = Uuid7.generate();
    private final UUID restricted = Uuid7.generate();

    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final ParticipantRepository participants = Mockito.mock(ParticipantRepository.class);

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }

    @Nested
    @DisplayName("direct messages go to requests")
    class Routing {

        private final MessageRequestRepository requests = Mockito.mock(MessageRequestRepository.class);
        private final InteractionLimits limits = Mockito.mock(InteractionLimits.class);
        private final ConversationEntity conversation =
                ConversationEntity.direct(Uuid7.generate(), restrictor, restricted, restrictor, NOW);

        @SuppressWarnings("unchecked")
        private final MessageService service = new MessageService(Mockito.mock(MessageRepository.class),
                Mockito.mock(ConversationRepository.class), participants, requests,
                Mockito.mock(ConversationMembership.class), Mockito.mock(ConversationProjector.class),
                Mockito.mock(HiddenMessageStore.class), Mockito.mock(PresenceStore.class),
                Mockito.mock(MediaAccess.class), privacy, socialGraph, Mockito.mock(RateLimiter.class),
                Mockito.mock(DomainEventPublisher.class), Clock.fixed(NOW, ZoneOffset.UTC),
                PropertiesFixture.defaults(), Mockito.mock(EffectiveLimits.class),
                Mockito.mock(MessageAttachmentStore.class), Mockito.mock(MessageSearchStore.class),
                Mockito.mock(com.nexora.media.api.AttachmentLimits.class), Mockito.mock(SignedCursor.class),
                Mockito.mock(PlatformTransactionManager.class), Mockito.mock(LinkGuard.class),
                Mockito.mock(ObjectProvider.class), limits);

        Routing() {
            // WHO_CAN_MESSAGE would admit the sender: without restrict/limits this conversation just flows.
            when(privacy.canInteract(any(), any(), eq(PrivacySetting.WHO_CAN_MESSAGE), any()))
                    .thenReturn(Mockito.mock(PrivacyDecision.class));
            when(requests.findAllForConversation(conversation.getId())).thenReturn(List.of());
        }

        private MessageService.Deliverability send(UUID sender, UUID recipient) {
            return service.resolveDeliverability(principal(sender), conversation, List.of(recipient), NOW);
        }

        @Test
        @DisplayName("without either control, a permitted sender is delivered and no request is opened")
        void baseline() {
            assertThat(send(restricted, restrictor).deliverable()).isTrue();
            verify(requests, never()).save(any());
        }

        @Test
        @DisplayName("a restricted sender's message opens a pending request to the restrictor, even mid-conversation")
        void restrictedGoesToRequests() {
            when(socialGraph.restricts(restrictor, restricted)).thenReturn(true);

            MessageService.Deliverability result = send(restricted, restrictor);
            assertThat(result.deliverable()).isFalse();
            ArgumentCaptor<MessageRequestEntity> opened = ArgumentCaptor.forClass(MessageRequestEntity.class);
            verify(requests).save(opened.capture());
            assertThat(opened.getValue().getRecipientId()).isEqualTo(restrictor);
            assertThat(opened.getValue().getState()).isEqualTo(MessageRequestState.PENDING);
        }

        @Test
        @DisplayName("a restriction reopens a request the restrictor had accepted")
        void restrictionReopensAccepted() {
            when(socialGraph.restricts(restrictor, restricted)).thenReturn(true);
            MessageRequestEntity accepted = MessageRequestEntity.pending(Uuid7.generate(), conversation.getId(),
                    restricted, restrictor, NOW.minusSeconds(3600));
            accepted.accept(NOW.minusSeconds(1800));
            when(requests.findAllForConversation(conversation.getId())).thenReturn(List.of(accepted));

            assertThat(send(restricted, restrictor).deliverable()).isFalse();
            assertThat(accepted.getState()).isEqualTo(MessageRequestState.PENDING);
        }

        @Test
        @DisplayName("the restrictor's own replies still reach the restricted account, who therefore notices nothing")
        void restrictorRepliesStillDeliver() {
            when(socialGraph.restricts(restrictor, restricted)).thenReturn(true);
            MessageRequestEntity shield = MessageRequestEntity.pending(Uuid7.generate(), conversation.getId(),
                    restricted, restrictor, NOW.minusSeconds(60));
            when(requests.findAllForConversation(conversation.getId())).thenReturn(List.of(shield));

            assertThat(send(restrictor, restricted).deliverable()).isTrue();
        }

        @Test
        @DisplayName("an interaction limit routes a new conversation to requests but leaves an accepted one alone")
        void limits() {
            when(limits.limits(restrictor, restricted, InteractionLimits.Surface.MESSAGES)).thenReturn(true);
            assertThat(send(restricted, restrictor).deliverable()).isFalse();

            MessageRequestEntity accepted = MessageRequestEntity.pending(Uuid7.generate(), conversation.getId(),
                    restricted, restrictor, NOW.minusSeconds(3600));
            accepted.accept(NOW.minusSeconds(1800));
            when(requests.findAllForConversation(conversation.getId())).thenReturn(List.of(accepted));
            assertThat(send(restricted, restrictor).deliverable()).isTrue();
            assertThat(accepted.getState()).isEqualTo(MessageRequestState.ACCEPTED);
        }
    }

    @Nested
    @DisplayName("receipts and presence")
    class Visibility {

        @Test
        @DisplayName("a restrictor reading a direct conversation writes no shared receipt")
        void noReceiptInDirect() {
            ReceiptStore receipts = Mockito.mock(ReceiptStore.class);
            MessageRepository messages = Mockito.mock(MessageRepository.class);
            ConversationMembership membership = Mockito.mock(ConversationMembership.class);
            ConversationEntity conversation =
                    ConversationEntity.direct(Uuid7.generate(), restrictor, restricted, restricted, NOW);
            ParticipantEntity self = ParticipantEntity.member(conversation.getId(), restrictor, NOW);
            ParticipantEntity other = ParticipantEntity.member(conversation.getId(), restricted, NOW);
            MessageEntity message = Mockito.mock(MessageEntity.class);
            when(message.getId()).thenReturn(Uuid7.generate());
            when(message.getCreatedAt()).thenReturn(NOW);
            when(membership.requireWithConversationForUpdate(any(), eq(conversation.getId())))
                    .thenReturn(new ConversationMembership.Resolved(conversation, self));
            when(messages.findInConversation(eq(conversation.getId()), any())).thenReturn(Optional.of(message));
            when(participants.findActiveMembers(conversation.getId())).thenReturn(List.of(self, other));
            PrivacySettings receiptsOn = Mockito.mock(PrivacySettings.class);
            when(receiptsOn.flag(PrivacySetting.READ_RECEIPTS)).thenReturn(true);
            when(privacy.settingsOf(restrictor)).thenReturn(receiptsOn);
            when(socialGraph.restricts(restrictor, restricted)).thenReturn(true);

            DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
            ReceiptService service = new ReceiptService(receipts, participants, messages, membership, privacy,
                    Clock.fixed(NOW, ZoneOffset.UTC), socialGraph, events, Mockito.mock(com.nexora.messaging.infrastructure.HiddenMessageStore.class));
            assertThat(service.markRead(principal(restrictor), conversation.getId(), message.getId())).isZero();
            verify(receipts, never()).markReadThrough(any(), any(), any(), any());
            // Nor a MessageRead: the outbox row would be a durable record of the receipt that was withheld.
            verify(events, never()).publish(any());
        }

        @Test
        @DisplayName("in a group, the restrictor's receipt is withheld from the restricted member only")
        void groupReceiptFiltered() {
            ReceiptStore receipts = Mockito.mock(ReceiptStore.class);
            UUID conversationId = Uuid7.generate();
            UUID messageId = Uuid7.generate();
            UUID bystander = Uuid7.generate();
            PrivacySettings on = Mockito.mock(PrivacySettings.class);
            when(on.flag(PrivacySetting.READ_RECEIPTS)).thenReturn(true);
            when(privacy.settingsOf(any(UUID.class))).thenReturn(on);
            when(privacy.settingsOf(Mockito.<java.util.Collection<UUID>>any()))
                    .thenReturn(Map.of(restrictor, on, bystander, on));
            when(receipts.readersOf(eq(conversationId), any()))
                    .thenReturn(Map.of(messageId, Set.of(restrictor, bystander)));
            when(socialGraph.restrictingAmong(eq(restricted), any())).thenReturn(Set.of(restrictor));

            ConversationProjector projector = new ConversationProjector(Mockito.mock(ConversationRepository.class),
                    participants, Mockito.mock(MessageRepository.class), Mockito.mock(MessageRequestRepository.class),
                    receipts, Mockito.mock(AccountDirectory.class), Mockito.mock(MediaAccess.class),
                    Mockito.mock(ViewerReactions.class), privacy, Mockito.mock(MessageAttachmentStore.class),
                    socialGraph, Mockito.mock(com.nexora.messaging.infrastructure.HiddenMessageStore.class));

            assertThat(projector.visibleReaders(restricted, conversationId, List.of(messageId)))
                    .containsEntry(messageId, Set.of(bystander));
        }

        @Test
        @DisplayName("presence of a restrictor reads as hidden, exactly like presence switched off")
        void presenceHidden() {
            PresenceStore store = Mockito.mock(PresenceStore.class);
            PrivacySettings everyone = Mockito.mock(PrivacySettings.class);
            when(everyone.level(any())).thenReturn(PrivacyLevel.EVERYONE);
            when(privacy.settingsOf(Mockito.<java.util.Collection<UUID>>any())).thenReturn(Map.of(restrictor, everyone));
            when(store.presenceOf(any())).thenReturn(Map.of(restrictor, new PresenceStore.Presence(true, NOW)));
            when(privacy.relationshipFor(any(), eq(restrictor))).thenReturn(new Relationship(restricted, restrictor,
                    false, false, true, true, true, false, false, true, -1));

            PresenceService service = new PresenceService(store, participants,
                    Mockito.mock(ConversationMembership.class), privacy);
            assertThat(service.presenceOf(principal(restricted), List.of(restrictor)).get(restrictor))
                    .isEqualTo(PresenceService.Presence.hidden());
        }
    }
}
