package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.AttachmentLimits;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.MessageView;
import com.nexora.messaging.infrastructure.*;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class MessageHistoryPageDbTest {
    @Test
    @SuppressWarnings("unchecked")
    void memberHistoryTraversesTimestampTiesAndOnlyProjectsVisibleMessages() {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(MessageEntity.class)
                .addAnnotatedClass(ConversationEntity.class).addAnnotatedClass(ParticipantEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID conversation = UUID.randomUUID(), second = UUID.randomUUID(),
                viewer = UUID.randomUUID(), other = UUID.randomUUID(), outsider = UUID.randomUUID();
        Instant joined = Instant.parse("2026-12-01T10:00:00.123456Z");
        Instant tied = joined.plusNanos(2000);
        // Same milliseconds, exact microseconds and ordered UUIDs exercise both key columns.
        UUID prejoin = UUID.randomUUID(), atJoin = UUID.randomUUID(), later = UUID.randomUUID(),
                hiddenId = UUID.randomUUID(), replyToHidden = UUID.randomUUID();
        List<UUID> ties = new ArrayList<>();
        for (int i = 0; i < 7; i++) ties.add(new UUID(0x1020304050607080L, i + 10L));
        // The tie UUIDs have a fixture-local prefix in the random conversation partition.
        var jdbc = new JdbcTemplate(ds);
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var snapshot = new TransactionTemplate(manager);
            snapshot.setReadOnly(true);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var messages = factory.getRepository(MessageRepository.class);
            var conversations = factory.getRepository(ConversationRepository.class);
            var participants = factory.getRepository(ParticipantRepository.class);
            var requests = mock(MessageRequestRepository.class);
            var membership = new ConversationMembership(conversations, participants);
            var hidden = new HiddenMessageStore(jdbc);
            var privacy = mock(PrivacyDecisionService.class);
            when(privacy.settingsOf(any(UUID.class))).thenAnswer(call -> PrivacySettings.defaults(call.getArgument(0), false));
            var graph = mock(SocialGraph.class);
            var media = mock(MediaAccess.class);
            var attachments = mock(MessageAttachmentStore.class);
            var projector = new ConversationProjector(conversations, participants, messages, requests,
                    mock(ReceiptStore.class), mock(AccountDirectory.class), media, mock(ViewerReactions.class),
                    privacy, attachments, graph, hidden);
            var props = PropertiesFixture.defaults();
            var clock = Clock.fixed(joined.plusSeconds(10), ZoneOffset.UTC);
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var service = new MessageService(messages, conversations, participants, requests, membership, projector,
                    hidden, mock(PresenceStore.class), media, privacy, graph, mock(RateLimiter.class),
                    mock(DomainEventPublisher.class), clock, props, limits, attachments, mock(MessageSearchStore.class),
                    mock(AttachmentLimits.class), new SignedCursor(props, clock), manager, mock(LinkGuard.class),
                    mock(ObjectProvider.class), mock(InteractionLimits.class));
            tx.executeWithoutResult(s -> {
                em.persist(ConversationEntity.group(conversation, "History fixture", other, joined.minusSeconds(10)));
                em.persist(ConversationEntity.group(second, "Second fixture", other, joined.minusSeconds(10)));
                em.flush();
                em.persist(ParticipantEntity.member(conversation, viewer, joined));
                em.persist(ParticipantEntity.member(conversation, other, joined.minusSeconds(10)));
                em.persist(ParticipantEntity.member(second, viewer, joined));
                em.persist(MessageEntity.of(prejoin, conversation, other, MessageEntity.Kind.TEXT, "Prejoin fixture",
                        null, null, null, null, joined.minusNanos(1000)));
                em.persist(MessageEntity.of(atJoin, conversation, other, MessageEntity.Kind.TEXT, "At join fixture",
                        prejoin, null, null, null, joined));
                em.persist(MessageEntity.of(later, conversation, other, MessageEntity.Kind.TEXT, "Later fixture",
                        null, null, null, null, tied.plusNanos(1000)));
                for (UUID id : ties) em.persist(MessageEntity.of(id, conversation, other, MessageEntity.Kind.TEXT,
                        "Tie fixture", null, null, null, null, tied));
                em.persist(MessageEntity.of(hiddenId, conversation, other, MessageEntity.Kind.TEXT,
                        "Hidden fixture", null, null, null, null, tied.plusNanos(2000)));
                em.persist(MessageEntity.of(replyToHidden, conversation, other, MessageEntity.Kind.TEXT,
                        "Reply fixture", hiddenId, null, null, null, tied.plusNanos(3000)));
                hidden.hide(conversation, hiddenId, viewer, joined.plusSeconds(1));
                hidden.hide(conversation, ties.get(3), viewer, joined.plusSeconds(1));
            });

            NexoraPrincipal current = principal(viewer);
            var first = snapshot.execute(s -> service.historyPage(current, conversation, null, 3));
            assertThat(first.items()).extracting(MessageView::id)
                    .containsExactly(replyToHidden, later, ties.getLast());
            assertThat(first.items().getFirst().replyPreview()).isNull();
            assertThat(first.nextCursor()).isNotNull();
            String originalCursor = first.nextCursor();
            assertThatThrownBy(() -> snapshot.execute(s -> service.historyPage(principal(other), conversation, originalCursor,3)))
                    .isInstanceOfSatisfying(NexoraException.class, ex -> assertThat(ex.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            assertThatThrownBy(() -> snapshot.execute(s -> service.historyPage(current, second, originalCursor,3)))
                    .isInstanceOfSatisfying(NexoraException.class, ex -> assertThat(ex.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            assertThatThrownBy(() -> snapshot.execute(s -> service.historyPage(principal(outsider), conversation,null,3)))
                    .isInstanceOfSatisfying(NexoraException.class, ex -> assertThat(ex.code()).isEqualTo(ErrorCode.CONVERSATION_NOT_FOUND));

            List<MessageView> all = new ArrayList<>(first.items());
            String next = first.nextCursor();
            for (int i = 0; next != null && i < 5; i++) {
                String cursor = next;
                var page = snapshot.execute(s -> service.historyPage(current, conversation, cursor,3));
                all.addAll(page.items()); next = page.nextCursor();
            }
            assertThat(next).isNull();
            List<UUID> expected = new ArrayList<>(List.of(replyToHidden,later));
            ties.reversed().stream().filter(id -> !id.equals(ties.get(3))).forEach(expected::add);
            expected.add(atJoin);
            assertThat(all).extracting(MessageView::id).containsExactlyElementsOf(expected);
            assertThat(all.getLast().replyPreview()).isNull();
            assertThat(all).extracting(MessageView::id).doesNotContain(prejoin, hiddenId, ties.get(3));
            var otherPage = snapshot.execute(s -> service.historyPage(principal(other), conversation, null, 20));
            assertThat(otherPage.items()).extracting(MessageView::id).contains(prejoin, hiddenId, ties.get(3));
            assertThat(otherPage.nextCursor()).isNull();
            assertThat(snapshot.execute(s -> service.historyPage(current, second, null, 3)).items()).isEmpty();

            // A rejoin moves the membership floor and invalidates a previous continuation.
            tx.executeWithoutResult(s -> participants.findActive(conversation, viewer).orElseThrow().rejoin(tied.plusNanos(1000)));
            assertThatThrownBy(() -> snapshot.execute(s -> service.historyPage(current, conversation, originalCursor,3)))
                    .isInstanceOfSatisfying(NexoraException.class, ex -> assertThat(ex.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            assertThat(snapshot.execute(s -> service.historyPage(current, conversation,null,10)).items())
                    .extracting(MessageView::id).containsExactly(replyToHidden,later);
        } finally {
            jdbc.update("DELETE FROM messaging_message_hidden WHERE conversation_id = ? OR conversation_id = ?",conversation,second);
            jdbc.update("DELETE FROM messaging_message WHERE conversation_id = ? OR conversation_id = ?",conversation,second);
            jdbc.update("DELETE FROM messaging_conversation WHERE id = ? OR id = ?",conversation,second);
        }
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en","IN");
    }
}
