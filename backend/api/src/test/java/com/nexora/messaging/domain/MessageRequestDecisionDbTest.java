package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.api.MessageRequestState;
import com.nexora.messaging.api.MessagingEvents;
import com.nexora.messaging.infrastructure.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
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

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class MessageRequestDecisionDbTest {
    @Test
    void recipientDecisionsHaveOneDurableOutcomeAndOneAcceptedEvent() throws Exception {
        var ds=ThrowawayPostgres.dataSource();
        var cfg=new Configuration().addAnnotatedClass(ConversationEntity.class).addAnnotatedClass(ParticipantEntity.class)
                .addAnnotatedClass(MessageEntity.class).addAnnotatedClass(MessageRequestEntity.class).addAnnotatedClass(OutboxEvent.class);
        cfg.getProperties().put("hibernate.connection.datasource",ds);
        cfg.setProperty("hibernate.hbm2ddl.auto","validate");
        var recipient=UUID.randomUUID();var stranger=UUID.randomUUID();
        List<Fixture> fixtures=List.of(new Fixture(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID()),
                new Fixture(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID()),
                new Fixture(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID()));
        var accepted=fixtures.get(0);var declined=fixtures.get(1);var simultaneous=fixtures.get(2);
        var now=Instant.parse("2026-12-01T10:00:00Z");
        var clock=Clock.fixed(now,ZoneOffset.UTC);var jdbc=new JdbcTemplate(ds);
        try(EntityManagerFactory emf=cfg.buildSessionFactory()) {
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            var tx=new TransactionTemplate(manager);
            var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            var conversations=factory.getRepository(ConversationRepository.class);
            var participants=factory.getRepository(ParticipantRepository.class);
            var messages=factory.getRepository(MessageRepository.class);
            var requests=factory.getRepository(MessageRequestRepository.class);
            var outbox=factory.getRepository(OutboxEventRepository.class);
            var events=new DomainEventPublisher(outbox,new PlatformConfiguration().nexoraObjectMapper(),clock);
            var privacy=mock(PrivacyDecisionService.class);
            var projector=new ConversationProjector(conversations,participants,messages,requests,mock(ReceiptStore.class),
                    mock(AccountDirectory.class),mock(MediaAccess.class),mock(ViewerReactions.class),privacy,
                    mock(MessageAttachmentStore.class),mock(SocialGraph.class),new HiddenMessageStore(jdbc),clock);
            var service=new MessageRequestService(requests,conversations,participants,messages,projector,events,clock);
            tx.executeWithoutResult(s -> {
                for(var f:fixtures){
                    var c=ConversationEntity.direct(f.conversation(),recipient,f.sender(),f.sender(),now.minusSeconds(10));
                    UUID message=UUID.randomUUID();
                    c.recordMessage(message,now.minusSeconds(5));
                    em.persist(c);em.flush();
                    em.persist(ParticipantEntity.member(f.conversation(),recipient,now.minusSeconds(10)));
                    em.persist(ParticipantEntity.member(f.conversation(),f.sender(),now.minusSeconds(10)));
                    em.persist(MessageRequestEntity.pending(f.request(),f.conversation(),f.sender(),recipient,now.minusSeconds(5)));
                    em.persist(MessageEntity.of(message,f.conversation(),f.sender(),MessageEntity.Kind.TEXT,"Backlog fixture",
                            null,null,null,null,now.minusSeconds(5)));
                }
            });
            NexoraPrincipal actor=principal(recipient);
            assertThat(tx.<Long>execute(s -> service.pendingCount(actor))).isEqualTo(3);
            assertCode(ErrorCode.NOT_FOUND,() -> tx.execute(s -> service.accept(principal(stranger),accepted.request())));
            assertCode(ErrorCode.NOT_FOUND,() -> tx.executeWithoutResult(s -> service.decline(principal(accepted.sender()),accepted.request())));
            var pool=Executors.newFixedThreadPool(2);
            try {
                var go=new CountDownLatch(1);
                var a=pool.submit(() -> {go.await();return tx.execute(s -> service.accept(actor,accepted.request()));});
                var b=pool.submit(() -> {go.await();return tx.execute(s -> service.accept(actor,accepted.request()));});
                go.countDown();
                for(var receipt:List.of(a.get(20,TimeUnit.SECONDS),b.get(20,TimeUnit.SECONDS))){
                    assertThat(receipt.request().state()).isEqualTo("ACCEPTED");
                    assertThat(receipt.id()).isEqualTo(accepted.conversation());
                }
                assertThat(eventCount(jdbc,accepted.request())).isEqualTo(1);
                assertThat(jdbc.queryForObject("SELECT payload->>'backloggedCount' FROM platform_outbox_event WHERE aggregate_id=? AND event_type=?",
                        String.class,accepted.request(),MessagingEvents.MessageRequestAccepted.TYPE)).isEqualTo("1");
                assertCode(ErrorCode.CONFLICT,() -> tx.executeWithoutResult(s -> service.decline(actor,accepted.request())));
                assertThat(tx.<Optional<ParticipantEntity>>execute(s -> participants.findActive(accepted.conversation(),recipient))).isPresent();

                var goDecline=new CountDownLatch(1);
                var d1=pool.submit(() -> {goDecline.await();tx.executeWithoutResult(s -> service.decline(actor,declined.request()));return true;});
                var d2=pool.submit(() -> {goDecline.await();tx.executeWithoutResult(s -> service.decline(actor,declined.request()));return true;});
                goDecline.countDown();assertThat(d1.get(20,TimeUnit.SECONDS)).isTrue();assertThat(d2.get(20,TimeUnit.SECONDS)).isTrue();
                assertThat(eventCount(jdbc,declined.request())).isZero();
                assertCode(ErrorCode.CONFLICT,() -> tx.execute(s -> service.accept(actor,declined.request())));
                assertThat(tx.<Optional<ParticipantEntity>>execute(s -> participants.findActive(declined.conversation(),recipient))).isEmpty();
                var senderView=tx.execute(s -> projector.project(principal(declined.sender()),
                        conversations.findById(declined.conversation()).orElseThrow(),
                        participants.findActive(declined.conversation(),declined.sender()).orElseThrow()));
                assertThat(senderView.request()).isNull();

                var both=new CountDownLatch(1);
                var competingAccept=pool.submit(() -> {both.await();return receipt(() -> tx.execute(s -> service.accept(actor,simultaneous.request())));});
                var competingDecline=pool.submit(() -> {both.await();return receipt(() -> tx.executeWithoutResult(s -> service.decline(actor,simultaneous.request())));});
                both.countDown();
                assertThat(List.of(competingAccept.get(20,TimeUnit.SECONDS),competingDecline.get(20,TimeUnit.SECONDS)))
                        .containsExactlyInAnyOrder("OK","CONFLICT");
                var state=tx.execute(s -> requests.findById(simultaneous.request()).orElseThrow()).getState();
                boolean acceptedWinner=state==MessageRequestState.ACCEPTED;
                assertThat(state).isIn(MessageRequestState.ACCEPTED,MessageRequestState.DECLINED);
                assertThat(eventCount(jdbc,simultaneous.request())).isEqualTo(acceptedWinner?1:0);
                assertThat(tx.<Optional<ParticipantEntity>>execute(s -> participants.findActive(simultaneous.conversation(),recipient)).isPresent())
                        .isEqualTo(acceptedWinner);
                assertThat(tx.<Long>execute(s -> service.pendingCount(actor))).isZero();
            }finally{pool.shutdownNow();}
        } finally {
            for(var f:fixtures){
                jdbc.update("DELETE FROM platform_outbox_event WHERE aggregate_id=? AND event_type=?",f.request(),MessagingEvents.MessageRequestAccepted.TYPE);
                jdbc.update("DELETE FROM messaging_request WHERE id=?",f.request());
                jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",f.conversation());
                jdbc.update("DELETE FROM messaging_conversation WHERE id=?",f.conversation());
            }
        }
    }
    private static int eventCount(JdbcTemplate jdbc,UUID request){
        return jdbc.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE aggregate_id=? AND event_type=?",
                Integer.class,request,MessagingEvents.MessageRequestAccepted.TYPE);
    }
    private static String receipt(Runnable op){
        try{op.run();return "OK";}catch(NexoraException e){return e.code().name();}
    }
    private static void assertCode(ErrorCode code,Runnable op){
        assertThatThrownBy(op::run).isInstanceOfSatisfying(NexoraException.class,e -> assertThat(e.code()).isEqualTo(code));
    }
    private record Fixture(UUID request,UUID conversation,UUID sender){}
    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
