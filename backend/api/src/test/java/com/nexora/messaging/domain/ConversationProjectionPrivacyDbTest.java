package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.api.MessageView;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.HiddenMessageStore;
import com.nexora.messaging.infrastructure.HiddenMessageStore.MessageKey;
import com.nexora.messaging.infrastructure.MessageAttachmentStore;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.MessageRequestRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.ReceiptStore;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Real, migrated PostgreSQL and JPA repositories; only the unrelated account/media/receipt ports
 * are synthetic. Transactions are rolled back individually and must run only on disposable test DBs.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("messaging: actual PostgreSQL projection privacy and inbox paging")
class ConversationProjectionPrivacyDbTest {

    private static final Instant START = Instant.parse("2026-12-25T10:00:00Z");
    private static final Instant OLD = START.plusSeconds(10);
    private static final Instant JOINED = START.plusSeconds(20);
    private static final Instant NEW = START.plusSeconds(30);

    private static EntityManagerFactory emf;
    private static EntityManager em;
    private static TransactionTemplate tx;
    private static ConversationRepository conversations;
    private static ParticipantRepository participants;
    private static MessageRepository messages;
    private static MessageRequestRepository requests;
    private static HiddenMessageStore hidden;
    private static ConversationProjector projector;

    @BeforeAll
    static void wireRealRepositories() {
        var dataSource = ThrowawayPostgres.dataSource();
        var configuration = new Configuration()
                .addAnnotatedClass(ConversationEntity.class)
                .addAnnotatedClass(ParticipantEntity.class)
                .addAnnotatedClass(MessageEntity.class)
                .addAnnotatedClass(MessageRequestEntity.class);
        configuration.getProperties().put("hibernate.connection.datasource", dataSource);
        configuration.setProperty("hibernate.hbm2ddl.auto", "validate");
        emf = configuration.buildSessionFactory();

        var manager = new JpaTransactionManager(emf);
        manager.setJpaDialect(new HibernateJpaDialect());
        manager.setDataSource(dataSource);
        manager.afterPropertiesSet();
        tx = new TransactionTemplate(manager);

        em = SharedEntityManagerCreator.createSharedEntityManager(emf);
        var factory = new JpaRepositoryFactory(em);
        conversations = factory.getRepository(ConversationRepository.class);
        participants = factory.getRepository(ParticipantRepository.class);
        messages = factory.getRepository(MessageRepository.class);
        requests = factory.getRepository(MessageRequestRepository.class);
        hidden = new HiddenMessageStore(ThrowawayPostgres.jdbc());

        PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
        when(privacy.settingsOf(any(UUID.class))).thenReturn(mock(PrivacySettings.class));
        projector = new ConversationProjector(conversations, participants, messages, requests,
                mock(ReceiptStore.class), mock(AccountDirectory.class), mock(MediaAccess.class),
                mock(ViewerReactions.class), privacy, mock(MessageAttachmentStore.class),
                mock(SocialGraph.class), hidden);
    }

    @AfterAll
    static void closeFactory() {
        if (emf != null) {
            emf.close();
        }
    }

    @Test
    void aNewOrReturningMemberCannotSeePreJoinTailCountOrReplyAndPagingStaysCorrect() {
        tx.executeWithoutResult(status -> {
            UUID a = UUID.randomUUID();
            UUID b = UUID.randomUUID();
            UUID c = UUID.randomUUID();
            UUID groupId = UUID.randomUUID();
            UUID olderGroupId = UUID.randomUUID();
            UUID oldId = UUID.randomUUID();
            UUID freshId = UUID.randomUUID();
            ConversationEntity group = ConversationEntity.group(groupId, "Synthetic history group", a, START);
            ConversationEntity older = ConversationEntity.group(olderGroupId, "Synthetic older group", a, START);
            MessageEntity old = MessageEntity.of(oldId, groupId, a, MessageEntity.Kind.IMAGE,
                    "private pre-join text", null, UUID.randomUUID(), null, null, OLD);
            group.recordMessage(oldId, OLD);
            em.persist(group);
            em.persist(older);
            em.flush();

            ParticipantEntity creator = ParticipantEntity.admin(groupId, a, START);
            ParticipantEntity existing = ParticipantEntity.member(groupId, b, START);
            ParticipantEntity newcomer = ParticipantEntity.member(groupId, c, JOINED);
            // Simulate someone returning with an old read marker: the join floor, not the
            // abandoned marker, determines what counts as unread.
            newcomer.markRead(oldId, START.plusSeconds(1));
            em.persist(creator);
            em.persist(existing);
            em.persist(newcomer);
            em.persist(ParticipantEntity.member(olderGroupId, c, START.plusSeconds(5)));
            em.persist(old);
            em.flush();

            List<ParticipantEntity> firstPage = participants.findInbox(c, null, 1);
            assertThat(firstPage).extracting(ParticipantEntity::getConversationId).containsExactly(groupId);
            ConversationView first = projector.projectInbox(principal(c), firstPage).getFirst();
            assertThat(first.lastMessage()).isNull();
            assertThat(first.lastMessageAt()).isEqualTo(JOINED);
            assertThat(first.unreadCount()).isZero();
            assertThat(participants.findInbox(c, first.lastMessageAt(), 1))
                    .extracting(ParticipantEntity::getConversationId).containsExactly(olderGroupId);

            ConversationView stillAllowed = projector.project(principal(b), group, existing);
            assertThat(stillAllowed.lastMessage().body()).isEqualTo("private pre-join text");
            assertThat(stillAllowed.unreadCount()).isEqualTo(1L);

            MessageEntity fresh = MessageEntity.of(freshId, groupId, a, MessageEntity.Kind.TEXT,
                    "new reply", oldId, null, null, null, NEW);
            em.persist(fresh);
            group.recordMessage(freshId, NEW);
            em.flush();

            ConversationView newView = projector.project(principal(c), group, newcomer);
            assertThat(newView.lastMessage().id()).isEqualTo(freshId);
            assertThat(newView.lastMessage().replyToMessageId()).isNull();
            assertThat(newView.unreadCount()).isEqualTo(1L);
            List<MessageView> visible = projector.projectMessages(principal(c), groupId,
                    messages.findAllInConversation(groupId, List.of(oldId, freshId)), Set.of());
            assertThat(visible).extracting(MessageView::id).containsExactly(freshId);
            assertThat(visible.getFirst().replyPreview()).isNull();
            assertThat(visible.getFirst().replyToMessageId()).isNull();

            MessageView existingReply = projector.projectMessages(principal(b), groupId, List.of(fresh), Set.of())
                    .getFirst();
            assertThat(existingReply.replyPreview().body()).isEqualTo("private pre-join text");
            assertThat(existingReply.replyToMessageId()).isEqualTo(oldId);
            assertThat(existingReply.replyPreview().media()).isEmpty();

            // Actual marker lookup uses the composite conversation/message key; another
            // conversation with the same message id must never hide this one.
            hidden.hide(olderGroupId, freshId, c, NEW);
            MessageKey current = new MessageKey(groupId, freshId);
            MessageKey elsewhere = new MessageKey(olderGroupId, freshId);
            assertThat(hidden.hiddenAmong(c, List.of(current, elsewhere))).containsExactly(elsewhere);
            assertThat(projector.project(principal(c), group, newcomer).lastMessage()).isNotNull();
            hidden.hide(groupId, freshId, c, NEW);
            assertThat(hidden.hiddenAmong(c, List.of(current, elsewhere))).containsExactlyInAnyOrder(current, elsewhere);
            assertThat(projector.project(principal(c), group, newcomer).lastMessage()).isNull();
            assertThat(projector.projectMessages(principal(c), groupId, List.of(fresh), Set.of())).isEmpty();
            assertThat(projector.project(principal(b), group, existing).lastMessage().id()).isEqualTo(freshId);

            newcomer.leave(NEW.plusSeconds(1));
            newcomer.rejoin(NEW.plusSeconds(2));
            em.flush();
            ConversationView returned = projector.project(principal(c), group, newcomer);
            assertThat(returned.lastMessage()).isNull();
            assertThat(returned.lastMessageAt()).isEqualTo(NEW.plusSeconds(2));
            assertThat(returned.unreadCount()).isZero();
            assertThat(projector.projectMessages(principal(c), groupId, List.of(fresh), Set.of())).isEmpty();
            status.setRollbackOnly();
        });
    }

    @Test
    void requesterCannotReadPendingOrDeclinedRequestMetadataButRecipientAcceptReceiptStillWorks() {
        tx.executeWithoutResult(status -> {
            UUID senderId = UUID.randomUUID();
            UUID acceptedRecipientId = UUID.randomUUID();
            UUID declinedRecipientId = UUID.randomUUID();
            UUID acceptedConversationId = UUID.randomUUID();
            UUID declinedConversationId = UUID.randomUUID();
            ConversationEntity acceptedConversation =
                    ConversationEntity.direct(acceptedConversationId, senderId, acceptedRecipientId, senderId, START);
            ConversationEntity declinedConversation =
                    ConversationEntity.direct(declinedConversationId, senderId, declinedRecipientId, senderId, START);
            em.persist(acceptedConversation);
            em.persist(declinedConversation);
            em.flush();

            ParticipantEntity senderAccepted = ParticipantEntity.member(acceptedConversationId, senderId, START);
            ParticipantEntity senderDeclined = ParticipantEntity.member(declinedConversationId, senderId, START);
            ParticipantEntity accepted = ParticipantEntity.member(acceptedConversationId, acceptedRecipientId, START);
            ParticipantEntity declined = ParticipantEntity.member(declinedConversationId, declinedRecipientId, START);
            em.persist(senderAccepted);
            em.persist(senderDeclined);
            em.persist(accepted);
            em.persist(declined);

            MessageRequestEntity acceptedRequest = MessageRequestEntity.pending(UUID.randomUUID(),
                    acceptedConversationId, senderId, acceptedRecipientId, OLD);
            MessageRequestEntity declinedRequest = MessageRequestEntity.pending(UUID.randomUUID(),
                    declinedConversationId, senderId, declinedRecipientId, OLD);
            em.persist(acceptedRequest);
            em.persist(declinedRequest);
            em.flush();

            assertThat(projector.project(principal(senderId), acceptedConversation, senderAccepted).request())
                    .isNull();
            ConversationView.RequestState pending =
                    projector.project(principal(acceptedRecipientId), acceptedConversation, accepted).request();
            assertThat(pending.requestId()).isEqualTo(acceptedRequest.getId());
            assertThat(pending.state()).isEqualTo("PENDING");
            assertThat(pending.incoming()).isTrue();

            acceptedRequest.accept(NEW);
            declinedRequest.decline(NEW);
            declined.leave(NEW);
            em.flush();

            ConversationView.RequestState acceptedReceipt =
                    projector.project(principal(acceptedRecipientId), acceptedConversation, accepted).request();
            assertThat(acceptedReceipt.requestId()).isEqualTo(acceptedRequest.getId());
            assertThat(acceptedReceipt.state()).isEqualTo("ACCEPTED");
            assertThat(acceptedReceipt.incoming()).isTrue();

            // Both by-id projection and the actual sender inbox use the same gate.
            assertThat(projector.project(principal(senderId), declinedConversation, senderDeclined).request())
                    .isNull();
            assertThat(projector.projectInbox(principal(senderId), participants.findInbox(senderId, null, 10)))
                    .extracting(ConversationView::request).containsOnlyNulls();
            assertThat(participants.findActive(declinedConversationId, declinedRecipientId)).isEmpty();
            status.setRollbackOnly();
        });
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
