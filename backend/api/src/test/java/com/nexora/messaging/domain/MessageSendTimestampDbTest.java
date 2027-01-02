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

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Native ordinary text send and its same-key replay use the stored PostgreSQL timestamp. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class MessageSendTimestampDbTest {
    @Test void roundsUpExactlyLikePostgres(){
        check("2027-01-02T11:00:00.123456789Z","2027-01-02T11:00:00.123457Z");
    }
    @Test void roundsDownExactlyLikePostgres(){
        check("2027-01-02T11:00:00.123456123Z","2027-01-02T11:00:00.123456Z");
    }
    @Test void carriesAcrossSecondExactlyLikePostgres(){
        check("2027-01-02T11:00:00.999999789Z","2027-01-02T11:00:01Z");
    }
    @Test void exactMicrosecondsRemainUnchanged(){
        check("2027-01-02T11:00:00.123456Z","2027-01-02T11:00:00.123456Z");
    }

    @SuppressWarnings("unchecked")
    private static void check(String operationAt,String persistedAt){
        Instant operation=Instant.parse(operationAt), expected=Instant.parse(persistedAt);
        var clock=Clock.fixed(operation,ZoneOffset.UTC);
        var ds=ThrowawayPostgres.dataSource();
        var cfg=new Configuration().addAnnotatedClass(ConversationEntity.class).addAnnotatedClass(ParticipantEntity.class)
                .addAnnotatedClass(MessageEntity.class).addAnnotatedClass(OutboxEvent.class);
        cfg.getProperties().put("hibernate.connection.datasource",ds);
        cfg.setProperty("hibernate.hbm2ddl.auto","validate");
        UUID id=UUID.randomUUID(),owner=UUID.randomUUID(),other=UUID.randomUUID();
        var jdbc=new JdbcTemplate(ds);var props=PropertiesFixture.defaults();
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
            when(link.check(any(),eq("message"),any())).thenReturn(new LinkGuard.Result(false,List.of()));
            var messageService=new MessageService(messages,conversations,participants,requests,membership,projector,
                    hidden,mock(PresenceStore.class),media,privacy,graph,mock(RateLimiter.class),events,clock,props,effective,
                    attachments,mock(MessageSearchStore.class),attachmentLimits,new SignedCursor(props,clock),manager,link,
                    mock(ObjectProvider.class),mock(InteractionLimits.class));
            var groups=new ConversationService(conversations,participants,messages,requests,membership,projector,privacy,graph,
                    account,mock(RateLimiter.class),events,clock,props);
            Instant joined=operation.minusSeconds(10).truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
            tx.executeWithoutResult(s->{
                em.persist(ConversationEntity.group(id,"Receipt time fixture",owner,joined));em.flush();
                em.persist(ParticipantEntity.admin(id,owner,joined));
                em.persist(ParticipantEntity.member(id,other,joined));
            });
            var actor=principal(owner);
            var outgoing=new MessageService.Outgoing("Ordinary message",null,List.of(),"send-key");
            var first=tx.execute(s->messageService.send(actor,id,outgoing));
            var replay=tx.execute(s->messageService.send(principal(owner),id,outgoing));
            var history=tx.execute(s->messageService.historyPage(actor,id,null,20)).items();
            var detail=tx.execute(s->groups.get(actor,id));
            var durable=tx.execute(s->conversations.findById(id).orElseThrow());
            assertThat(first.delivered()).isTrue();assertThat(replay.delivered()).isTrue();
            assertThat(history).hasSize(1);
            assertThat(replay.message().id()).isEqualTo(first.message().id());
            assertThat(history.getFirst().id()).isEqualTo(first.message().id());
            assertThat(detail.lastMessage().id()).isEqualTo(first.message().id());
            assertThat(durable.getLastMessageId()).isEqualTo(first.message().id());
            assertThat(durable.getMessageCount()).isOne();
            assertThat(first.message().body()).isEqualTo("Ordinary message");
            assertThat(replay.message().body()).isEqualTo(first.message().body());
            assertThat(jdbc.queryForObject("""
                    SELECT count(*) FROM platform_outbox_event WHERE payload->>'conversationId'=? AND event_type=?
                    """,Integer.class,id.toString(),MessagingEvents.MessageSent.TYPE)).isOne();
            var event=jdbc.queryForMap("""
                    SELECT payload->>'sentAt' AS sent_at,payload->>'occurredAt' AS occurred_at
                      FROM platform_outbox_event WHERE aggregate_id=? AND event_type=?
                    """,first.message().id(),MessagingEvents.MessageSent.TYPE);
            assertThat(Instant.parse((String)event.get("occurred_at"))).isEqualTo(operation);
            assertThat(List.of(first.message().sentAt(),replay.message().sentAt(),history.getFirst().sentAt(),
                    detail.lastMessage().sentAt(),detail.lastMessageAt(),durable.getLastMessageAt(),
                    Instant.parse((String)event.get("sent_at")))).containsOnly(expected);
        }finally{
            jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'conversationId'=? AND event_type=?",
                    id.toString(),MessagingEvents.MessageSent.TYPE);
            jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",id);
            jdbc.update("DELETE FROM messaging_conversation WHERE id=?",id);
        }
    }

    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
