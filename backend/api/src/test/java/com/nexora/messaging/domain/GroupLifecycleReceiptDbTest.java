package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.infrastructure.*;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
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

import java.time.*;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class GroupLifecycleReceiptDbTest {
    @Test
    void groupSystemReceiptsRemainVisibleAndRosterSuccessionIsConsistent() throws Exception {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(ConversationEntity.class)
                .addAnnotatedClass(ParticipantEntity.class).addAnnotatedClass(MessageEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID owner=UUID.randomUUID(), former=UUID.randomUUID(), remaining=UUID.randomUUID(), outsider=UUID.randomUUID();
        UUID succession=UUID.randomUUID(), full=UUID.randomUUID(), adminA=UUID.randomUUID(), adminB=UUID.randomUUID();
        long prefix=UUID.randomUUID().getMostSignificantBits();
        UUID successor=new UUID(prefix,1), second=new UUID(prefix,2);
        var cleanup=new ArrayList<>(List.of(succession,full));
        var jdbc=new JdbcTemplate(ds);
        var now=Instant.parse("2026-12-01T10:00:00Z");
        var clock=new AdjustableClock(now);
        try (EntityManagerFactory emf=cfg.buildSessionFactory()) {
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            var tx=new TransactionTemplate(manager);
            var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            var conversations=factory.getRepository(ConversationRepository.class);
            var participants=factory.getRepository(ParticipantRepository.class);
            var messages=factory.getRepository(MessageRepository.class);
            var requests=mock(MessageRequestRepository.class);
            var hidden=new HiddenMessageStore(jdbc);
            var privacy=mock(PrivacyDecisionService.class);
            when(privacy.canInteract(any(),any(),any(),any())).thenReturn(PrivacyDecision.allow());
            var graph=mock(SocialGraph.class);
            var accounts=mock(AccountDirectory.class);
            when(accounts.findAllById(anyCollection())).thenAnswer(call -> {
                Collection<UUID> ids=call.getArgument(0);
                return ids.stream().map(id -> new AccountDirectory.Account(id,"fixture","Fixture",
                        NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.AgeBand.ADULT_18_PLUS,"en","UTC","ROW",null,false,false)).toList();
            });
            var projector=new ConversationProjector(conversations,participants,messages,requests,mock(ReceiptStore.class),
                    accounts,mock(MediaAccess.class),mock(ViewerReactions.class),privacy,mock(MessageAttachmentStore.class),graph,hidden);
            var membership=new ConversationMembership(conversations,participants);
            var service=new ConversationService(conversations,participants,messages,requests,membership,projector,privacy,graph,
                    accounts,mock(RateLimiter.class),mock(DomainEventPublisher.class),clock,PropertiesFixture.defaults());

            var group=tx.execute(s -> service.createGroup(principal(owner),"Group fixture",List.of(former,remaining)));
            UUID id=group.conversation().id();cleanup.add(id);
            assertThat(group.omittedMembers()).isZero();
            assertThat(group.conversation().ownRole()).isEqualTo("ADMIN");
            assertThat(tx.execute(s -> conversations.findById(id).orElseThrow()).getMessageCount()).isZero();

            tx.executeWithoutResult(s -> service.promote(principal(owner),id,former));
            assertThat(tx.execute(s -> participants.findActive(id,former).orElseThrow()).isAdmin()).isTrue();
            clock.advance(1);
            tx.executeWithoutResult(s -> service.leave(principal(former),id));
            assertThat(tx.<Optional<ParticipantEntity>>execute(s -> participants.findActive(id,former))).isEmpty();
            assertThat(tx.execute(s -> conversations.findById(id).orElseThrow()).getMessageCount()).isEqualTo(1);
            var afterLeave=tx.execute(s -> service.get(principal(owner),id));
            assertThat(afterLeave.lastMessage().body()).isEqualTo("left the group");
            assertThat(afterLeave.lastMessageAt()).isEqualTo(clock.instant());
            assertThat(afterLeave.unreadCount()).isEqualTo(1);

            clock.advance(1);
            var added=tx.execute(s -> service.addMembers(principal(owner),id,List.of(former)));
            assertThat(added.omittedMembers()).isZero();
            var rejoined=tx.execute(s -> participants.findActive(id,former).orElseThrow());
            assertThat(rejoined.isAdmin()).isFalse();
            assertThat(rejoined.getJoinedAt()).isEqualTo(clock.instant());
            assertThat(rejoined.getLastReadAt()).isNull();
            assertThat(added.conversation().lastMessage().body()).isEqualTo("added a participant");
            assertThat(tx.execute(s -> conversations.findById(id).orElseThrow()).getMessageCount()).isEqualTo(2);
            assertThat(tx.execute(s -> service.addMembers(principal(owner),id,List.of(former))).omittedMembers()).isZero();
            assertThat(tx.execute(s -> conversations.findById(id).orElseThrow()).getMessageCount()).isEqualTo(2);
            assertThatThrownBy(() -> tx.execute(s -> service.rename(principal(former),id,"Not yet")))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));

            var rejoinedHistory=tx.execute(s -> messages.findVisibleHistoryFirst(id,former,rejoined.getJoinedAt(),20));
            assertThat(rejoinedHistory).extracting(MessageEntity::getBody).containsExactly("added a participant");
            clock.advance(1);
            tx.executeWithoutResult(s -> service.removeMember(principal(owner),id,former));
            assertThatThrownBy(() -> tx.execute(s -> service.get(principal(former),id)))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONVERSATION_NOT_FOUND));
            clock.advance(1);
            var renamed=tx.execute(s -> service.rename(principal(owner),id,"Renamed fixture"));
            assertThat(renamed.title()).isEqualTo("Renamed fixture");
            assertThat(renamed.lastMessage().body()).isEqualTo("renamed the group");
            assertThat(tx.execute(s -> conversations.findById(id).orElseThrow()).getMessageCount()).isEqualTo(4);
            var legacy=tx.execute(s -> service.inbox(principal(remaining),null,20)).getFirst();
            var signed=tx.execute(s -> service.inboxPage(principal(remaining),null,20)).items().getFirst();
            assertThat(legacy.lastMessage().id()).isEqualTo(signed.lastMessage().id());
            assertThat(legacy.unreadCount()).isEqualTo(4);
            assertThat(signed.unreadCount()).isEqualTo(4);

            clock.advance(1);
            tx.executeWithoutResult(s -> service.leave(principal(owner),id));
            assertThat(tx.execute(s -> participants.findActive(id,remaining).orElseThrow()).isAdmin()).isTrue();
            assertThat(tx.execute(s -> conversations.findById(id).orElseThrow()).getMessageCount()).isEqualTo(5);
            assertThat(tx.execute(s -> service.get(principal(remaining),id)).lastMessage().body()).isEqualTo("left the group");
            assertThatThrownBy(() -> tx.execute(s -> service.rename(principal(outsider),id,"No membership")))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONVERSATION_NOT_FOUND));

            // The same conversation lock orders ordinary simultaneous admin departures.
            tx.executeWithoutResult(s -> {
                em.persist(ConversationEntity.group(succession,"Succession fixture",adminA,now));
                em.persist(ConversationEntity.group(full,"Full fixture",owner,now));
                em.flush();
                em.persist(ParticipantEntity.admin(succession,adminA,now));
                em.persist(ParticipantEntity.admin(succession,adminB,now));
                em.persist(ParticipantEntity.member(succession,second,now.plusSeconds(1)));
                em.persist(ParticipantEntity.member(succession,successor,now.plusSeconds(1)));
                em.persist(ParticipantEntity.admin(full,owner,now));
                for (int i=1;i<256;i++) em.persist(ParticipantEntity.member(full,i==1?remaining:UUID.randomUUID(),now));
            });
            var pool=Executors.newFixedThreadPool(2);
            var gate=new CountDownLatch(1);
            try {
                var a=pool.submit(() -> {gate.await();tx.executeWithoutResult(s -> service.leave(principal(adminA),succession));return true;});
                var b=pool.submit(() -> {gate.await();tx.executeWithoutResult(s -> service.leave(principal(adminB),succession));return true;});
                gate.countDown();assertThat(a.get(20,TimeUnit.SECONDS)).isTrue();assertThat(b.get(20,TimeUnit.SECONDS)).isTrue();
            } finally {pool.shutdownNow();}
            assertThat(tx.<List<ParticipantEntity>>execute(s -> participants.findAdmins(succession))).extracting(ParticipantEntity::getUserId).containsExactly(successor);
            assertThat(tx.execute(s -> conversations.findById(succession).orElseThrow()).getMessageCount()).isEqualTo(2);
            // At capacity, asking to add an existing member is a harmless no-op.
            assertThat(tx.execute(s -> service.addMembers(principal(owner),full,List.of(remaining))).omittedMembers()).isZero();
            assertThat(tx.<Long>execute(s -> participants.countActiveMembers(full))).isEqualTo(256);
            assertThat(tx.execute(s -> conversations.findById(full).orElseThrow()).getMessageCount()).isZero();
        } finally {
            for(UUID id:cleanup) {
                jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",id);
                jdbc.update("DELETE FROM messaging_conversation WHERE id=?",id);
            }
        }
    }

    private static final class AdjustableClock extends Clock {
        private Instant time;
        private AdjustableClock(Instant time){this.time=time;}
        void advance(long seconds){time=time.plusSeconds(seconds);}
        @Override public ZoneId getZone(){return ZoneOffset.UTC;}
        @Override public Clock withZone(ZoneId zone){return this;}
        @Override public Instant instant(){return time;}
    }
    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
