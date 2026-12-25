package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.AttachmentLimits;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.MessageView;
import com.nexora.messaging.api.MessagingEvents;
import com.nexora.messaging.infrastructure.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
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

import java.time.*;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ConversationSendReceiptDbTest {
    @Test
    @SuppressWarnings("unchecked")
    void concurrentOrdinarySendsAndGroupSystemLinesKeepExactCounterTailAndOutbox() throws Exception {
        var ds=ThrowawayPostgres.dataSource();
        var cfg=new Configuration().addAnnotatedClass(ConversationEntity.class).addAnnotatedClass(ParticipantEntity.class)
                .addAnnotatedClass(MessageEntity.class).addAnnotatedClass(OutboxEvent.class);
        cfg.getProperties().put("hibernate.connection.datasource",ds);
        cfg.setProperty("hibernate.hbm2ddl.auto","validate");
        UUID id=UUID.randomUUID(),owner=UUID.randomUUID(),other=UUID.randomUUID();
        Instant now=Instant.parse("2026-12-01T10:00:00.123456Z");
        var clock=new AdjustableClock(now);var jdbc=new JdbcTemplate(ds);var props=PropertiesFixture.defaults();
        try(EntityManagerFactory emf=cfg.buildSessionFactory()){
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();
            var tx=new TransactionTemplate(manager);
            var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            var conversations=factory.getRepository(ConversationRepository.class);
            var participants=factory.getRepository(ParticipantRepository.class);
            var messages=factory.getRepository(MessageRepository.class);
            var requests=mock(MessageRequestRepository.class);
            var hidden=new HiddenMessageStore(jdbc);
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            var privacy=mock(PrivacyDecisionService.class);
            when(privacy.settingsOf(any(UUID.class))).thenAnswer(call -> PrivacySettings.defaults(call.getArgument(0),false));
            var graph=mock(SocialGraph.class);var account=mock(AccountDirectory.class);
            var media=mock(MediaAccess.class);var attachments=mock(MessageAttachmentStore.class);
            var membership=new ConversationMembership(conversations,participants);
            var projector=new ConversationProjector(conversations,participants,messages,requests,mock(ReceiptStore.class),
                    account,media,mock(ViewerReactions.class),privacy,attachments,graph,hidden,clock);
            var effective=mock(EffectiveLimits.class);when(effective.current()).thenReturn(props.limits());
            var attachmentLimits=mock(AttachmentLimits.class);when(attachmentLimits.maxPerMessage()).thenReturn(10);
            var link=mock(LinkGuard.class);
            var loaded=new CyclicBarrier(2);
            // Both ordinary send calls reach this point after loading the same conversation, before appending.
            when(link.check(any(),eq("message"),any())).thenAnswer(call -> {
                String body=call.getArgument(0);
                if(body.startsWith("Simultaneous")) loaded.await(20,TimeUnit.SECONDS);
                return new LinkGuard.Result(false,List.of());
            });
            var messageService=new MessageService(messages,conversations,participants,requests,membership,projector,
                    hidden,mock(PresenceStore.class),media,privacy,graph,mock(RateLimiter.class),events,clock,props,effective,
                    attachments,mock(MessageSearchStore.class),attachmentLimits,new SignedCursor(props,clock),manager,link,
                    mock(ObjectProvider.class),mock(InteractionLimits.class));
            var groups=new ConversationService(conversations,participants,messages,requests,membership,projector,privacy,graph,
                    account,mock(RateLimiter.class),events,clock,props);
            tx.executeWithoutResult(s -> {
                em.persist(ConversationEntity.group(id,"Receipt fixture",owner,now.minusSeconds(10)));em.flush();
                em.persist(ParticipantEntity.admin(id,owner,now.minusSeconds(10)));
                em.persist(ParticipantEntity.member(id,other,now.minusSeconds(10)));
            });
            var pool=Executors.newFixedThreadPool(2);
            MessageService.Sent a,b;
            try{
                var first=pool.submit(() -> tx.execute(s -> messageService.send(principal(owner),id,
                        new MessageService.Outgoing("Simultaneous first",null,List.of(),"one"))));
                var second=pool.submit(() -> tx.execute(s -> messageService.send(principal(other),id,
                        new MessageService.Outgoing("Simultaneous second",null,List.of(),"two"))));
                a=first.get(30,TimeUnit.SECONDS);b=second.get(30,TimeUnit.SECONDS);
            }finally{pool.shutdownNow();}
            assertThat(a.delivered()).isTrue();assertThat(b.delivered()).isTrue();
            assertThat(a.message().id()).isNotEqualTo(b.message().id());
            assertThat(a.message().body()).isEqualTo("Simultaneous first");
            assertThat(b.message().body()).isEqualTo("Simultaneous second");
            var expectedTail=tx.execute(s -> messages.findVisibleHistoryFirst(id,owner,now.minusSeconds(10),5)).getFirst();
            var persisted=tx.execute(s -> conversations.findById(id).orElseThrow());
            assertThat(persisted.getMessageCount()).isEqualTo(2);
            assertThat(persisted.getLastMessageAt()).isEqualTo(now);
            assertThat(persisted.getLastMessageId()).isEqualTo(expectedTail.getId());
            assertThat(tx.execute(s -> groups.get(principal(owner),id)).lastMessage().id()).isEqualTo(expectedTail.getId());
            assertThat(tx.execute(s -> groups.inboxPage(principal(owner),null,20)).items().getFirst().lastMessage().id())
                    .isEqualTo(expectedTail.getId());
            assertThat(tx.execute(s -> messageService.historyPage(principal(owner),id,null,20)).items())
                    .extracting(MessageView::id).containsExactlyInAnyOrder(a.message().id(),b.message().id());
            assertThat(eventCount(jdbc,id,MessagingEvents.MessageSent.TYPE)).isEqualTo(2);
            assertThat(jdbc.queryForObject("""
                    SELECT payload ->> 'senderId' FROM platform_outbox_event WHERE aggregate_id=? AND event_type=?
                    """,String.class,a.message().id(),MessagingEvents.MessageSent.TYPE)).isEqualTo(owner.toString());

            clock.time=now.plusSeconds(1);
            var renamed=tx.execute(s -> groups.rename(principal(owner),id,"Renamed"));
            UUID systemId=renamed.lastMessage().id();
            assertThat(renamed.lastMessage().body()).isEqualTo("renamed the group");
            assertThat(tx.execute(s -> conversations.findById(id).orElseThrow()).getMessageCount()).isEqualTo(3);
            tx.executeWithoutResult(s -> messageService.deleteForEveryone(principal(owner),id,a.message().id()));
            var afterUnsend=tx.execute(s -> conversations.findById(id).orElseThrow());
            assertThat(afterUnsend.getMessageCount()).isEqualTo(3);
            assertThat(afterUnsend.getLastMessageId()).isEqualTo(systemId);
            assertThat(eventCount(jdbc,id,MessagingEvents.MessageDeleted.TYPE)).isEqualTo(1);

            clock.time=now.plusSeconds(2);
            var third=tx.execute(s -> messageService.send(principal(owner),id,new MessageService.Outgoing("Last fixture",null,List.of(),"three")));
            tx.executeWithoutResult(s -> messageService.deleteForEveryone(principal(owner),id,third.message().id()));
            var afterTailUnsend=tx.execute(s -> conversations.findById(id).orElseThrow());
            assertThat(afterTailUnsend.getMessageCount()).isEqualTo(4);
            assertThat(afterTailUnsend.getLastMessageId()).isNull();
            assertThat(afterTailUnsend.getLastMessageAt()).isEqualTo(clock.instant());
            assertThat(eventCount(jdbc,id,MessagingEvents.MessageSent.TYPE)).isEqualTo(3);
            assertThat(eventCount(jdbc,id,MessagingEvents.MessageDeleted.TYPE)).isEqualTo(2);
        }finally{
            jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'conversationId'=? AND event_type IN (?,?)",
                    id.toString(),MessagingEvents.MessageSent.TYPE,MessagingEvents.MessageDeleted.TYPE);
            jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",id);
            jdbc.update("DELETE FROM messaging_conversation WHERE id=?",id);
        }
    }

    private static int eventCount(JdbcTemplate jdbc,UUID id,String eventType){
        return jdbc.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE payload->>'conversationId'=? AND event_type=?",
                Integer.class,id.toString(),eventType);
    }
    private static final class AdjustableClock extends Clock {
        private volatile Instant time;
        private AdjustableClock(Instant time){this.time=time;}
        @Override public ZoneId getZone(){return ZoneOffset.UTC;}
        @Override public Clock withZone(ZoneId zone){return this;}
        @Override public Instant instant(){return time;}
    }
    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
