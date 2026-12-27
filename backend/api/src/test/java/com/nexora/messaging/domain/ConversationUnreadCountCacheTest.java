package com.nexora.messaging.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.HiddenMessageStore;
import com.nexora.messaging.infrastructure.MessageAttachmentStore;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.MessageRequestRepository;
import com.nexora.messaging.infrastructure.MessageSearchStore;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.PresenceStore;
import com.nexora.messaging.infrastructure.ReceiptStore;
import com.nexora.platform.cache.CacheKey;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.cache.InMemoryCache;
import com.nexora.platform.config.EffectiveLimits;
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
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.PlatformTransactionManager;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * {@code unread:conversations:<userId>}: the global messaging badge read through for 30 s, evicted on send, unsend,
 * read-marker move, leave and decline.
 */
@DisplayName("messaging: unread conversation count cache")
class ConversationUnreadCountCacheTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    private final UUID me = Uuid7.generate();
    private final UUID other = Uuid7.generate();
    private final ParticipantRepository participants = Mockito.mock(ParticipantRepository.class);
    private final MessageRepository messages = Mockito.mock(MessageRepository.class);
    private final ConversationMembership membership = Mockito.mock(ConversationMembership.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final InMemoryCache store = new InMemoryCache(new ObjectMapper(), CLOCK);

    private final ConversationEntity group = ConversationEntity.group(Uuid7.generate(), "g", other, NOW);

    private CacheKey key(UUID id) {
        return CacheKey.of("conversations", id.toString());
    }

    private void cached(UUID id, long count) {
        store.put(CacheNamespace.UNREAD_COUNT, key(id), count);
    }

    private boolean isCached(UUID id) {
        return store.get(CacheNamespace.UNREAD_COUNT, key(id), Long.class).isPresent();
    }

    private ConversationService conversations(CachePort cache) {
        return new ConversationService(Mockito.mock(ConversationRepository.class), participants, messages,
                Mockito.mock(MessageRequestRepository.class), membership, Mockito.mock(ConversationProjector.class),
                privacy, Mockito.mock(SocialGraph.class), Mockito.mock(AccountDirectory.class),
                Mockito.mock(RateLimiter.class), Mockito.mock(DomainEventPublisher.class), CLOCK,
                PropertiesFixture.defaults(), cache);
    }

    @Test
    @DisplayName("the badge is computed once, then served from the cache")
    void hitAfterMiss() {
        when(participants.findConversationIdsWithUnread(eq(me), anyInt()))
                .thenReturn(List.of(Uuid7.generate(), Uuid7.generate()));
        ConversationService service = conversations(store);

        assertThat(service.unreadConversationCount(principal(me))).isEqualTo(2L);
        assertThat(service.unreadConversationCount(principal(me))).isEqualTo(2L);

        verify(participants, times(1)).findConversationIdsWithUnread(eq(me), anyInt());
    }

    @Test
    @DisplayName("leaving evicts the leaver's badge, loudly")
    void leaveEvicts() {
        cached(me, 1);
        ParticipantEntity self = ParticipantEntity.member(group.getId(), me, NOW.minusSeconds(3600));
        when(membership.requireWithConversationForUpdate(any(), eq(group.getId())))
                .thenReturn(new ConversationMembership.Resolved(group, self));
        when(participants.findActiveMembers(group.getId()))
                .thenReturn(List.of(ParticipantEntity.admin(group.getId(), other, NOW.minusSeconds(7200))));

        conversations(store).leave(principal(me), group.getId());

        assertThat(isCached(me)).isFalse();

        CachePort broken = Mockito.mock(CachePort.class);
        doThrow(new CachePort.CacheEvictionFailedException("down", null)).when(broken).evictAll(any(), any());
        ParticipantEntity again = ParticipantEntity.member(group.getId(), me, NOW.minusSeconds(3600));
        when(membership.requireWithConversationForUpdate(any(), eq(group.getId())))
                .thenReturn(new ConversationMembership.Resolved(group, again));
        assertThatThrownBy(() -> conversations(broken).leave(principal(me), group.getId()))
                .isInstanceOf(CachePort.CacheEvictionFailedException.class);
    }

    @Test
    @DisplayName("moving the read marker evicts the reader's badge")
    void markReadEvicts() {
        cached(me, 3);
        ParticipantEntity self = ParticipantEntity.member(group.getId(), me, NOW.minusSeconds(3600));
        when(membership.requireWithConversationForUpdate(any(), eq(group.getId())))
                .thenReturn(new ConversationMembership.Resolved(group, self));
        MessageEntity through = Mockito.mock(MessageEntity.class);
        UUID messageId = Uuid7.generate();
        when(through.getId()).thenReturn(messageId);
        when(through.getCreatedAt()).thenReturn(NOW.minusSeconds(10));
        when(messages.findInConversation(group.getId(), messageId)).thenReturn(Optional.of(through));
        PrivacySettings settings = Mockito.mock(PrivacySettings.class);
        when(settings.flag(PrivacySetting.READ_RECEIPTS)).thenReturn(false);
        when(privacy.settingsOf(me)).thenReturn(settings);

        new ReceiptService(Mockito.mock(ReceiptStore.class), participants, messages, membership, privacy, CLOCK,
                Mockito.mock(SocialGraph.class), Mockito.mock(DomainEventPublisher.class), Mockito.mock(HiddenMessageStore.class), store)
                .markRead(principal(me), group.getId(), messageId);

        assertThat(isCached(me)).isFalse();
    }

    @Test
    @DisplayName("declining a request evicts the decliner's badge")
    void declineEvicts() {
        cached(me, 1);
        MessageRequestRepository requests = Mockito.mock(MessageRequestRepository.class);
        MessageRequestEntity request =
                MessageRequestEntity.pending(Uuid7.generate(), group.getId(), other, me, NOW.minusSeconds(60));
        when(requests.findOwnedForDecision(request.getId(), me)).thenReturn(Optional.of(request));
        when(participants.findActive(group.getId(), me))
                .thenReturn(Optional.of(ParticipantEntity.member(group.getId(), me, NOW.minusSeconds(60))));

        new MessageRequestService(requests, Mockito.mock(ConversationRepository.class), participants, messages,
                Mockito.mock(ConversationProjector.class), Mockito.mock(DomainEventPublisher.class), CLOCK, store)
                .decline(principal(me), request.getId());

        assertThat(isCached(me)).isFalse();
    }

    @Test
    @DisplayName("sending evicts every recipient's badge, not the sender's")
    void sendEvicts() {
        cached(other, 0);
        cached(me, 5);
        when(membership.requireWithConversation(any(), eq(group.getId()))).thenReturn(
                new ConversationMembership.Resolved(group,
                        ParticipantEntity.member(group.getId(), me, NOW.minusSeconds(3600))));
        when(participants.findActiveMembers(group.getId())).thenReturn(List.of(
                ParticipantEntity.member(group.getId(), me, NOW.minusSeconds(3600)),
                ParticipantEntity.admin(group.getId(), other, NOW.minusSeconds(7200))));

        messageService(store).send(principal(me), group.getId(),
                new MessageService.Outgoing("hello", null, List.of(), null));

        assertThat(isCached(other)).isFalse();
        assertThat(isCached(me)).isTrue();
    }

    @Test
    @DisplayName("unsending evicts everyone else's badge")
    void unsendEvicts() {
        cached(other, 1);
        MessageEntity message = Mockito.mock(MessageEntity.class);
        UUID messageId = Uuid7.generate();
        when(message.getId()).thenReturn(messageId);
        when(message.getSenderId()).thenReturn(me);
        when(message.withinDeleteWindow(any(), any())).thenReturn(true);
        when(messages.findInConversation(group.getId(), messageId)).thenReturn(Optional.of(message));
        when(participants.findActiveMembers(group.getId())).thenReturn(List.of(
                ParticipantEntity.member(group.getId(), me, NOW.minusSeconds(3600)),
                ParticipantEntity.admin(group.getId(), other, NOW.minusSeconds(7200))));

        messageService(store).deleteForEveryone(principal(me), group.getId(), messageId);

        assertThat(isCached(other)).isFalse();
    }

    @SuppressWarnings("unchecked")
    private MessageService messageService(CachePort cache) {
        EffectiveLimits limits = Mockito.mock(EffectiveLimits.class);
        when(limits.current()).thenReturn(PropertiesFixture.defaults().limits());
        com.nexora.media.api.AttachmentLimits attachmentLimits = Mockito.mock(com.nexora.media.api.AttachmentLimits.class);
        when(attachmentLimits.maxPerMessage()).thenReturn(10);
        ConversationRepository conversations = Mockito.mock(ConversationRepository.class);
        when(conversations.appendMessageReceipt(any(), any(), any())).thenReturn(1);
        return new MessageService(messages, conversations, participants,
                Mockito.mock(MessageRequestRepository.class), membership, Mockito.mock(ConversationProjector.class),
                Mockito.mock(HiddenMessageStore.class), Mockito.mock(PresenceStore.class),
                Mockito.mock(MediaAccess.class), privacy, Mockito.mock(SocialGraph.class),
                Mockito.mock(RateLimiter.class), Mockito.mock(DomainEventPublisher.class), CLOCK,
                PropertiesFixture.defaults(), limits, Mockito.mock(MessageAttachmentStore.class),
                Mockito.mock(MessageSearchStore.class), attachmentLimits, Mockito.mock(SignedCursor.class),
                Mockito.mock(PlatformTransactionManager.class), Mockito.mock(LinkGuard.class),
                Mockito.mock(ObjectProvider.class), Mockito.mock(InteractionLimits.class), cache);
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
