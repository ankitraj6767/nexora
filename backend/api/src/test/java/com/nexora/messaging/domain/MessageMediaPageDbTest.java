package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.AttachmentLimits;
import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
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
class MessageMediaPageDbTest {
    @Test
    @SuppressWarnings("unchecked")
    void galleryTraversesSparseHistoryAndPreservesAttachmentOccurrences() {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(MessageEntity.class)
                .addAnnotatedClass(ConversationEntity.class).addAnnotatedClass(ParticipantEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID conversation = UUID.randomUUID(), viewer = UUID.randomUUID(), other = UUID.randomUUID();
        Instant joined = Instant.parse("2026-12-01T10:00:00.123456Z");
        Instant tied = joined.plusNanos(2000);
        UUID legacy = new UUID(0x1020304050607080L, 1L), forward = new UUID(0x1020304050607080L, 2L),
                reply = new UUID(0x1020304050607080L, 3L), multi = new UUID(0x1020304050607080L, 4L),
                oldText = UUID.randomUUID(), textOne = UUID.randomUUID(), textTwo = UUID.randomUUID(),
                absent = UUID.randomUUID(), tombstone = UUID.randomUUID();
        UUID assetA = UUID.randomUUID(), assetB = UUID.randomUUID(), missing = UUID.randomUUID();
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
            var attachments = new MessageAttachmentStore(jdbc);
            var mediaA = new MediaView(assetA, "IMAGE", "READY", "image/png", 1, 1, null, null, null, List.of(), null);
            var mediaB = new MediaView(assetB, "IMAGE", "PROCESSING", "image/png", null, null, null, null, null, List.of(), null);
            when(media.renderAll(anyCollection())).thenAnswer(call -> {
                Collection<UUID> ids = call.getArgument(0);
                Map<UUID, MediaView> current = new HashMap<>();
                if (ids.contains(assetA)) current.put(assetA, mediaA);
                if (ids.contains(assetB)) current.put(assetB, mediaB);
                return current;
            });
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
                em.persist(ConversationEntity.group(conversation, "Gallery fixture", other, joined.minusSeconds(10)));
                em.flush();
                em.persist(ParticipantEntity.member(conversation, viewer, joined));
                em.persist(ParticipantEntity.member(conversation, other, joined.minusSeconds(10)));
                em.persist(MessageEntity.of(oldText, conversation, other, MessageEntity.Kind.TEXT, "Old text",
                        null, null, null, null, joined));
                em.persist(MessageEntity.of(legacy, conversation, other, MessageEntity.Kind.IMAGE, null,
                        null, assetA, null, null, tied));
                em.persist(MessageEntity.forwarded(forward, conversation, other, MessageEntity.Kind.IMAGE, null,
                        assetA, legacy, null, tied));
                em.persist(MessageEntity.of(reply, conversation, other, MessageEntity.Kind.TEXT, "Reply",
                        multi, null, null, null, tied));
                em.persist(MessageEntity.of(multi, conversation, other, MessageEntity.Kind.IMAGE, null,
                        null, assetB, null, null, tied));
                attachments.insert(conversation, multi, List.of(assetB, assetA));
                em.persist(MessageEntity.of(textOne, conversation, other, MessageEntity.Kind.TEXT, "Text one",
                        null, null, null, null, tied.plusNanos(1000)));
                em.persist(MessageEntity.of(textTwo, conversation, other, MessageEntity.Kind.TEXT, "Text two",
                        null, null, null, null, tied.plusNanos(2000)));
                em.persist(MessageEntity.of(absent, conversation, other, MessageEntity.Kind.IMAGE, null,
                        null, missing, null, null, tied.minusNanos(1000)));
                var deleted = MessageEntity.of(tombstone, conversation, other, MessageEntity.Kind.IMAGE, null,
                        null, assetA, null, null, tied.minusNanos(1000));
                deleted.deleteForEveryone(tied.plusSeconds(1));
                em.persist(deleted);
            });

            NexoraPrincipal current = principal(viewer);
            var first = snapshot.execute(s -> service.mediaPage(current, conversation, null, 2));
            assertThat(first.items()).isEmpty();
            assertThat(first.nextCursor()).isNotNull();
            assertThat(first.totalCount()).isNull();
            var history = snapshot.execute(s -> service.historyPage(current, conversation, null, 2));
            assertThat(history.items()).extracting(MessageView::id).containsExactly(textTwo, textOne);
            assertThatThrownBy(() -> snapshot.execute(s -> service.mediaPage(current, conversation, history.nextCursor(), 2)))
                    .isInstanceOfSatisfying(NexoraException.class, ex -> assertThat(ex.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            assertThatThrownBy(() -> snapshot.execute(s -> service.historyPage(current, conversation, first.nextCursor(), 2)))
                    .isInstanceOfSatisfying(NexoraException.class, ex -> assertThat(ex.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            var secondPage = snapshot.execute(s -> service.mediaPage(current, conversation, first.nextCursor(), 2));
            assertThat(secondPage.items()).extracting(MessageView::id).containsExactly(multi);
            assertThat(secondPage.items().getFirst().attachments()).extracting(MediaView::id).containsExactly(assetB, assetA);
            assertThat(secondPage.items().getFirst().attachments().getFirst().status()).isEqualTo("PROCESSING");
            assertThat(secondPage.nextCursor()).isNotNull();
            when(graph.blockedByAmong(eq(viewer), anyCollection())).thenReturn(Set.of(other));
            var third = snapshot.execute(s -> service.mediaPage(current, conversation, secondPage.nextCursor(), 2));
            assertThat(third.items()).extracting(MessageView::id).containsExactly(forward, legacy);
            assertThat(third.items()).allSatisfy(row -> {
                assertThat(row.attachments()).extracting(MediaView::id).containsExactly(assetA);
                assertThat(row.fromBlockedAccount()).isTrue();
            });
            assertThat(third.nextCursor()).isNotNull();
            var fourth = snapshot.execute(s -> service.mediaPage(current, conversation, third.nextCursor(), 2));
            assertThat(fourth.items()).isEmpty();
            assertThat(fourth.nextCursor()).isNotNull();
            var last = snapshot.execute(s -> service.mediaPage(current, conversation, fourth.nextCursor(), 2));
            assertThat(last.items()).isEmpty();
            assertThat(last.nextCursor()).isNull();
        } finally {
            jdbc.update("DELETE FROM messaging_message_attachment WHERE conversation_id = ?", conversation);
            jdbc.update("DELETE FROM messaging_message WHERE conversation_id = ?", conversation);
            jdbc.update("DELETE FROM messaging_conversation WHERE id = ?", conversation);
        }
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en","IN");
    }
}
