package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.infrastructure.*;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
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

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ConversationMuteReceiptDbTest {
    @Test
    void finiteMuteExpiresForItsOwnerInBothInboxAndDetailWithoutAWrite() {
        var ds=ThrowawayPostgres.dataSource();
        var cfg=new Configuration().addAnnotatedClass(ConversationEntity.class)
                .addAnnotatedClass(ParticipantEntity.class).addAnnotatedClass(MessageEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource",ds);
        cfg.setProperty("hibernate.hbm2ddl.auto","validate");
        UUID id=UUID.randomUUID(), owner=UUID.randomUUID(), other=UUID.randomUUID();
        var start=Instant.parse("2026-12-01T10:00:00Z");
        var clock=new AdjustableClock(start);
        try(EntityManagerFactory emf=cfg.buildSessionFactory()) {
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            var tx=new TransactionTemplate(manager);
            var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            var conversations=factory.getRepository(ConversationRepository.class);
            var participants=factory.getRepository(ParticipantRepository.class);
            var messages=factory.getRepository(MessageRepository.class);
            var requests=mock(MessageRequestRepository.class);
            var privacy=mock(PrivacyDecisionService.class);
            var graph=mock(SocialGraph.class);
            var account=mock(AccountDirectory.class);
            var projector=new ConversationProjector(conversations,participants,messages,requests,mock(ReceiptStore.class),
                    account,mock(MediaAccess.class),mock(ViewerReactions.class),privacy,mock(MessageAttachmentStore.class),
                    graph,new HiddenMessageStore(new JdbcTemplate(ds)),clock);
            var service=new ConversationService(conversations,participants,messages,requests,
                    new ConversationMembership(conversations,participants),projector,privacy,graph,account,
                    mock(RateLimiter.class),mock(DomainEventPublisher.class),clock,PropertiesFixture.defaults());
            tx.executeWithoutResult(s -> {
                em.persist(ConversationEntity.group(id,"Mute fixture",owner,start));em.flush();
                em.persist(ParticipantEntity.admin(id,owner,start));
                em.persist(ParticipantEntity.member(id,other,start));
            });
            var actor=principal(owner);
            Instant until=start.plusSeconds(60);
            var receipt=tx.execute(s -> service.mute(actor,id,until));
            assertThat(receipt.muted()).isTrue();
            assertThat(receipt.mutedUntil()).isEqualTo(until);
            assertThat(tx.execute(s -> service.get(principal(other),id)).muted()).isFalse();

            clock.time=until.minusNanos(1000);
            assertThat(tx.execute(s -> service.inbox(actor,null,20)).getFirst().muted()).isTrue();
            assertThat(tx.execute(s -> service.inboxPage(actor,null,20)).items().getFirst().muted()).isTrue();
            clock.time=until;
            var detail=tx.execute(s -> service.get(actor,id));
            var legacy=tx.execute(s -> service.inbox(actor,null,20)).getFirst();
            var signed=tx.execute(s -> service.inboxPage(actor,null,20)).items().getFirst();
            for(var view:List.of(detail,legacy,signed)){
                assertThat(view.muted()).isFalse();assertThat(view.mutedUntil()).isNull();
            }
            // Expiry is a view of time, not a background write or reset of another member's settings.
            assertThat(tx.execute(s -> participants.findActive(id,owner).orElseThrow()).getMutedUntil()).isEqualTo(until);

            var extended=tx.execute(s -> service.mute(actor,id,until.plusSeconds(60)));
            assertThat(extended.muted()).isTrue();
            var cleared=tx.execute(s -> service.mute(actor,id,null));
            assertThat(cleared.muted()).isFalse();assertThat(cleared.mutedUntil()).isNull();
            assertThat(tx.execute(s -> participants.findActive(id,owner).orElseThrow()).getMutedUntil()).isNull();
        } finally {
            new JdbcTemplate(ds).update("DELETE FROM messaging_conversation WHERE id=?",id);
        }
    }

    private static final class AdjustableClock extends Clock {
        private Instant time;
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
