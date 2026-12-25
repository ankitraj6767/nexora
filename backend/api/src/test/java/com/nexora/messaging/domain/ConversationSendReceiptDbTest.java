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
        UUID id=UUID.randomUUID(),otherConversation=UUID.randomUUID(),owner=UUID.randomUUID(),other=UUID.randomUUID();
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

            // The same owner-scoped key, even from two simultaneous submissions, is one actual send.
            clock.time=now.plusSeconds(3);
            UUID asset=UUID.randomUUID();
            when(media.kindsOf(List.of(asset))).thenReturn(Map.of(asset,"IMAGE"));
            when(media.attach(eq(owner),eq(MediaAccess.AttachmentTarget.MESSAGE),any(UUID.class),eq(List.of(asset))))
                    .thenReturn(List.of(asset));
            var outgoing=new MessageService.Outgoing("Keyed caption",null,List.of(asset),"same-key");
            var samePool=Executors.newFixedThreadPool(2);
            var ready=new CyclicBarrier(2);
            MessageService.Sent one,two;
            try {
                var f1=samePool.submit(() -> {ready.await(20,TimeUnit.SECONDS);return tx.execute(s -> messageService.send(principal(owner),id,outgoing));});
                var f2=samePool.submit(() -> {ready.await(20,TimeUnit.SECONDS);return tx.execute(s -> messageService.send(principal(owner),id,outgoing));});
                one=f1.get(30,TimeUnit.SECONDS);two=f2.get(30,TimeUnit.SECONDS);
            } finally {samePool.shutdownNow();}
            assertThat(two.message().id()).isEqualTo(one.message().id());
            assertThat(two.message().body()).isEqualTo(one.message().body());
            assertThat(two.delivered()).isEqualTo(one.delivered());
            assertThat(two.requestId()).isEqualTo(one.requestId());
            verify(media,times(1)).attach(eq(owner),eq(MediaAccess.AttachmentTarget.MESSAGE),any(UUID.class),eq(List.of(asset)));
            assertThat(eventCount(jdbc,id,MessagingEvents.MessageSent.TYPE)).isEqualTo(4);
            assertThat(tx.execute(s -> conversations.findById(id).orElseThrow()).getMessageCount()).isEqualTo(5);
            var differentBody=new MessageService.Outgoing("Changed caption",null,List.of(asset),"same-key");
            var differentAsset=new MessageService.Outgoing("Keyed caption",null,List.of(UUID.randomUUID()),"same-key");
            conflict(() -> tx.execute(s -> messageService.send(principal(owner),id,differentBody)));
            conflict(() -> tx.execute(s -> messageService.send(principal(owner),id,differentAsset)));
            assertThat(eventCount(jdbc,id,MessagingEvents.MessageSent.TYPE)).isEqualTo(4);
            var independent=tx.execute(s -> messageService.send(principal(other),id,
                    new MessageService.Outgoing("Other own key",null,List.of(),"same-key")));
            assertThat(independent.message().id()).isNotEqualTo(one.message().id());
            assertThat(eventCount(jdbc,id,MessagingEvents.MessageSent.TYPE)).isEqualTo(5);
            tx.executeWithoutResult(s -> messageService.deleteForSelf(principal(owner),id,one.message().id()));
            conflict(() -> tx.execute(s -> messageService.send(principal(owner),id,outgoing)));
            tx.executeWithoutResult(s -> messageService.deleteForEveryone(principal(other),id,independent.message().id()));
            conflict(() -> tx.execute(s -> messageService.send(principal(other),id,
                    new MessageService.Outgoing("Other own key",null,List.of(),"same-key"))));
            assertThat(jdbc.queryForObject("SELECT send_fingerprint IS NULL FROM messaging_message WHERE conversation_id=? AND id=?",
                    Boolean.class,id,independent.message().id())).isTrue();
            // A historical correlation id is not a confirmed request. Even exact text is ambiguous.
            var legacy=UUID.randomUUID();
            jdbc.update("INSERT INTO messaging_message(id,conversation_id,sender_id,body,client_id,created_at) VALUES (?,?,?,?,?,?)",
                    legacy,id,owner,"Historic text","legacy-key",clock.instant().atOffset(ZoneOffset.UTC));
            conflict(() -> tx.execute(s -> messageService.send(principal(owner),id,
                    new MessageService.Outgoing("Historic text",null,List.of(),"legacy-key"))));
            assertThat(eventCount(jdbc,id,MessagingEvents.MessageSent.TYPE)).isEqualTo(5);
            var editable=new MessageService.Outgoing("Original editable",null,List.of(),"editable");
            var editedMessage=tx.execute(s -> messageService.send(principal(owner),id,editable));
            tx.execute(s -> messageService.edit(principal(owner),id,editedMessage.message().id(),"Edited text"));
            conflict(() -> tx.execute(s -> messageService.send(principal(owner),id,editable)));
            conflict(() -> tx.execute(s -> messageService.send(principal(owner),id,
                    new MessageService.Outgoing("Edited text",null,List.of(),"editable"))));
            assertThat(jdbc.queryForObject("SELECT send_fingerprint IS NULL FROM messaging_message WHERE conversation_id=? AND id=?",
                    Boolean.class,id,editedMessage.message().id())).isTrue();
            var rejoinKey=new MessageService.Outgoing("Before rejoin",null,List.of(),"rejoin-key");
            tx.execute(s -> messageService.send(principal(other),id,rejoinKey));
            clock.time=now.plusSeconds(5);
            tx.executeWithoutResult(s -> {
                var participant=participants.findActive(id,other).orElseThrow();
                participant.leave(clock.instant());participant.rejoin(clock.instant());
            });
            conflict(() -> tx.execute(s -> messageService.send(principal(other),id,rejoinKey)));
            assertThat(eventCount(jdbc,id,MessagingEvents.MessageSent.TYPE)).isEqualTo(7);
            assertThat(tx.execute(s -> conversations.findById(id).orElseThrow()).getMessageCount()).isEqualTo(8);
            tx.executeWithoutResult(s -> {
                em.persist(ConversationEntity.group(otherConversation,"Independent conversation",owner,now));em.flush();
                em.persist(ParticipantEntity.admin(otherConversation,owner,now));
                em.persist(ParticipantEntity.member(otherConversation,other,now));
            });
            var newConversationReceipt=tx.execute(s -> messageService.send(principal(owner),otherConversation,
                    new MessageService.Outgoing("Independent conversation key",null,List.of(),"same-key")));
            assertThat(newConversationReceipt.message().id()).isNotEqualTo(one.message().id());
            assertThat(eventCount(jdbc,otherConversation,MessagingEvents.MessageSent.TYPE)).isEqualTo(1);


        }finally{
            jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'conversationId'=? AND event_type IN (?,?)",
                    id.toString(),MessagingEvents.MessageSent.TYPE,MessagingEvents.MessageDeleted.TYPE);
            jdbc.update("DELETE FROM messaging_message_hidden WHERE conversation_id=?",id);
            jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",id);
            jdbc.update("DELETE FROM messaging_conversation WHERE id=?",id);
            jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'conversationId'=? AND event_type=?",
                    otherConversation.toString(),MessagingEvents.MessageSent.TYPE);
            jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",otherConversation);
            jdbc.update("DELETE FROM messaging_conversation WHERE id=?",otherConversation);
        }
    }

    private static void conflict(Runnable action) {
        org.assertj.core.api.Assertions.assertThatThrownBy(action::run)
                .isInstanceOfSatisfying(com.nexora.platform.error.NexoraException.class,
                        ex -> assertThat(ex.code()).isEqualTo(com.nexora.platform.error.ErrorCode.CONFLICT));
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
