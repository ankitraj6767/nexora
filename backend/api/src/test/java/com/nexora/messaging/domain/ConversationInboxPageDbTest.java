package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.infrastructure.*;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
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
import static org.mockito.Mockito.mock;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ConversationInboxPageDbTest {
    @Test
    void ownInboxUsesVisibleActivityAcrossTiesAndDoesNotCountHiddenMessages() {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(MessageEntity.class)
                .addAnnotatedClass(ConversationEntity.class).addAnnotatedClass(ParticipantEntity.class)
                .addAnnotatedClass(MessageRequestEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID viewer = UUID.randomUUID(), other = UUID.randomUUID(), outsider = UUID.randomUUID();
        long prefix = UUID.randomUUID().getMostSignificantBits();
        UUID a = new UUID(prefix, 1), b = new UUID(prefix, 2), pre = new UUID(prefix, 3),
                empty = new UUID(prefix, 4), allHidden = new UUID(prefix, 5), pending = new UUID(prefix, 6),
                notOwn = new UUID(prefix, 7), left = new UUID(prefix, 8);
        List<UUID> fixtureIds = List.of(a,b,pre,empty,allHidden,pending,notOwn,left);
        UUID aVisible = UUID.randomUUID(), aHidden = UUID.randomUUID(), preMsg = UUID.randomUUID(),
                hiddenOnly = UUID.randomUUID(), bVisible = UUID.randomUUID(), requestId = UUID.randomUUID(),
                pendingMsg = UUID.randomUUID();
        Instant base = Instant.parse("2026-12-01T10:00:00.123456Z");
        Instant tied = base.plusNanos(10000);
        var jdbc = new JdbcTemplate(ds);
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var read = new TransactionTemplate(manager);
            read.setReadOnly(true);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var messages = factory.getRepository(MessageRepository.class);
            var conversations = factory.getRepository(ConversationRepository.class);
            var participants = factory.getRepository(ParticipantRepository.class);
            var requests = factory.getRepository(MessageRequestRepository.class);
            var hidden = new HiddenMessageStore(jdbc);
            var privacy = mock(PrivacyDecisionService.class);
            var graph = mock(SocialGraph.class);
            var accounts = mock(AccountDirectory.class);
            var projector = new ConversationProjector(conversations, participants, messages, requests,
                    mock(ReceiptStore.class), accounts, mock(MediaAccess.class), mock(ViewerReactions.class),
                    privacy, mock(MessageAttachmentStore.class), graph, hidden);
            var service = new ConversationService(conversations,participants,messages,requests,
                    new ConversationMembership(conversations,participants),projector,privacy,graph,accounts,
                    mock(RateLimiter.class),mock(DomainEventPublisher.class),
                    Clock.fixed(base.plusSeconds(1),ZoneOffset.UTC),PropertiesFixture.defaults());
            tx.executeWithoutResult(s -> {
                for (UUID id : fixtureIds) {
                    var conversation = id.equals(pending)
                            ? ConversationEntity.direct(id, other, viewer, other, base)
                            : ConversationEntity.group(id, "Fixture", other, base);
                    em.persist(conversation);
                }
                em.flush();
                for (UUID id : fixtureIds) {
                    em.persist(ParticipantEntity.member(id,other,base));
                    if (!id.equals(notOwn)) {
                        Instant joined = id.equals(pre) ? base.plusNanos(12000) : base;
                        var member = ParticipantEntity.member(id,viewer,joined);
                        if (id.equals(left)) member.leave(base.plusNanos(1000));
                        em.persist(member);
                    }
                }
                // Every route uses ordinary fixture messages; the global tail may point at a hidden or prejoin row.
                write(em,conversations,a,aVisible,other,tied);
                write(em,conversations,a,aHidden,other,base.plusNanos(30000));
                hidden.hide(a,aHidden,viewer,base.plusNanos(40000));
                write(em,conversations,b,bVisible,other,tied);
                write(em,conversations,pre,preMsg,other,base.plusNanos(11000));
                write(em,conversations,allHidden,hiddenOnly,other,base.plusNanos(40000));
                hidden.hide(allHidden,hiddenOnly,viewer,base.plusNanos(50000));
                write(em,conversations,pending,pendingMsg,other,base.plusNanos(7000));
                em.persist(MessageRequestEntity.pending(requestId,pending,other,viewer,base.plusNanos(7000)));
                write(em,conversations,notOwn,UUID.randomUUID(),other,base.plusSeconds(1));
                write(em,conversations,left,UUID.randomUUID(),other,base.plusSeconds(1));
                // A synthetic previously joined group history makes the actual index seek observable.
                for (int i = 0; i < 256; i++) {
                    write(em,conversations,pre,UUID.randomUUID(),other,base.plusNanos(1000));
                }
            });
            NexoraPrincipal who = principal(viewer);
            Page<ConversationView> first = read.execute(s -> service.inboxPage(who,null,2));
            assertThat(first.items()).extracting(ConversationView::id).containsExactly(pre,b);
            assertThat(first.items().getFirst().lastMessage()).isNull();
            assertThat(first.items().getFirst().lastMessageAt()).isEqualTo(base.plusNanos(12000));
            assertThat(first.items().getFirst().unreadCount()).isZero();
            assertThat(first.nextCursor()).isNotNull();
            String anchor = first.nextCursor();
            assertThatThrownBy(() -> read.execute(s -> service.inboxPage(principal(other),anchor,2)))
                    .isInstanceOfSatisfying(NexoraException.class,e -> assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            List<ConversationView> rows = new ArrayList<>(first.items());
            String next = anchor;
            for (int i=0;i<4 && next!=null;i++) {
                String cursor = next;
                var page = read.execute(s -> service.inboxPage(who,cursor,2));
                rows.addAll(page.items()); next=page.nextCursor();
            }
            assertThat(next).isNull();
            assertThat(rows).extracting(ConversationView::id).containsExactly(pre,b,a,pending,allHidden,empty);
            Map<UUID,ConversationView> byId = new HashMap<>();
            rows.forEach(v -> byId.put(v.id(),v));
            assertThat(byId.get(a).lastMessage().id()).isEqualTo(aVisible);
            assertThat(byId.get(a).lastMessageAt()).isEqualTo(tied);
            assertThat(byId.get(a).unreadCount()).isEqualTo(1);
            assertThat(byId.get(allHidden).lastMessage()).isNull();
            assertThat(byId.get(allHidden).lastMessageAt()).isNull();
            assertThat(byId.get(allHidden).unreadCount()).isZero();
            assertThat(byId.get(empty).lastMessage()).isNull();
            assertThat(byId.get(empty).lastMessageAt()).isNull();
            assertThat(byId.get(pending).request().requestId()).isEqualTo(requestId);
            assertThat(byId.get(pending).request().incoming()).isTrue();
            var otherRows = read.execute(s -> service.inboxPage(principal(other),null,20)).items();
            assertThat(otherRows.stream().filter(v -> v.id().equals(a)).findFirst().orElseThrow().lastMessage().id()).isEqualTo(aHidden);
            assertThat(otherRows.stream().filter(v -> v.id().equals(pending)).findFirst().orElseThrow().request()).isNull();
            assertThat(read.execute(s -> service.inboxPage(principal(outsider),null,20)).items()).isEmpty();

            String plan = String.join("\n",jdbc.queryForList("""
                    EXPLAIN (COSTS OFF) SELECT m.id,m.created_at FROM messaging_message m
                     WHERE m.conversation_id=? AND m.created_at>=?
                       AND NOT EXISTS (SELECT 1 FROM messaging_message_hidden h WHERE h.conversation_id=m.conversation_id
                                       AND h.message_id=m.id AND h.user_id=?)
                     ORDER BY m.created_at DESC,m.id DESC LIMIT 1
                    """,String.class,pre,base.plusNanos(12000).atOffset(ZoneOffset.UTC),viewer));
            System.out.println("Visible inbox tail lookup plan:\n" + plan);
            // Verify the parent index has all 16 partition indexes; planner choice depends on row distribution.
            assertThat(jdbc.queryForObject("""
                    SELECT count(*) FROM pg_inherits WHERE inhparent='messaging_message_history_keyset_idx'::regclass
                    """,Integer.class)).isEqualTo(16);
        } finally {
            jdbc.update("DELETE FROM messaging_request WHERE id=?",requestId);
            for (UUID id : fixtureIds) {
                jdbc.update("DELETE FROM messaging_message_hidden WHERE conversation_id=?",id);
                jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",id);
                jdbc.update("DELETE FROM messaging_conversation WHERE id=?",id);
            }
        }
    }

    private static void write(EntityManager em, ConversationRepository conversations,UUID conversation,
                              UUID message,UUID sender,Instant at) {
        em.persist(MessageEntity.of(message,conversation,sender,MessageEntity.Kind.TEXT,"Fixture",
                null,null,null,null,at));
        conversations.findById(conversation).orElseThrow().recordMessage(message,at);
    }
    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
