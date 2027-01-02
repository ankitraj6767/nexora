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
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ConversationSettingsSparseDbTest {
    private static final Instant NOW=Instant.parse("2027-01-02T10:00:00Z");
    private static final Instant UNTIL=NOW.plusSeconds(3600);
    private enum Choice { MUTE, LEVEL }

    @Test void muteThenNotificationLevelRetainBoth() throws Exception { race(Choice.MUTE,Choice.LEVEL); }
    @Test void notificationLevelThenMuteRetainBoth() throws Exception { race(Choice.LEVEL,Choice.MUTE); }

    private static void race(Choice first,Choice second) throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var result=f.apply(first,f.owner,f.id);f.em.flush();
                held.countDown();await(release);return result;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var started=new CountDownLatch(1);
                var b=pool.submit(()->f.tx.execute(s->{started.countDown();return f.apply(second,f.owner,f.id);}));
                assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
                try{b.get(3,TimeUnit.SECONDS);}catch(TimeoutException expected){/* first transaction holds a write */}
                release.countDown();
                f.assertChoice(first,a.get(30,TimeUnit.SECONDS));
                var secondReceipt=b.get(30,TimeUnit.SECONDS);
                f.assertChoice(second,secondReceipt);
                var current=f.read(f.owner,f.id);
                f.assertChoice(first,current);f.assertChoice(second,current);
                f.assertChoice(first,secondReceipt);
                var other=f.read(f.other,f.id);
                assertThat(other.muted()).isFalse();assertThat(other.notificationLevel()).isEqualTo("ALL");
            }finally{release.countDown();}
        }
    }

    @Test void independentConversationRemainsEditableWhileFirstTransactionHeld() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var second=f.seed();
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var result=f.apply(Choice.MUTE,f.owner,f.id);f.em.flush();
                held.countDown();await(release);return result;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.tx.execute(s->f.apply(Choice.LEVEL,f.other,second)));
                f.assertChoice(Choice.LEVEL,b.get(15,TimeUnit.SECONDS));
                release.countDown();f.assertChoice(Choice.MUTE,a.get(30,TimeUnit.SECONDS));
                assertThat(f.read(f.owner,second).muted()).isFalse();
                assertThat(f.read(f.other,f.id).notificationLevel()).isEqualTo("ALL");
            }finally{release.countDown();}
        }
    }

    @Test void sequentialIndependentMemberSettingsAndUnmuteRemainExact(){
        try(var f=new Fixture()){
            f.tx.execute(s->f.apply(Choice.MUTE,f.owner,f.id));
            f.tx.execute(s->f.apply(Choice.LEVEL,f.other,f.id));
            f.tx.execute(s->f.apply(Choice.LEVEL,f.owner,f.id));
            var cleared=f.tx.execute(s->f.service.mute(principal(f.owner),f.id,null));
            assertThat(cleared.muted()).isFalse();assertThat(cleared.mutedUntil()).isNull();
            f.assertChoice(Choice.LEVEL,cleared);
            f.assertChoice(Choice.LEVEL,f.read(f.other,f.id));
            assertThat(f.read(f.other,f.id).muted()).isFalse();
            assertThat(f.read(f.owner,f.id).notificationLevel()).isEqualTo("MENTIONS");
        }
    }

    @Test void rolledBackSettingDoesNotPersistOrObstructNextOrdinaryChange(){
        try(var f=new Fixture()){
            f.tx.executeWithoutResult(s->{f.apply(Choice.MUTE,f.owner,f.id);s.setRollbackOnly();});
            assertThat(f.read(f.owner,f.id).muted()).isFalse();
            var level=f.tx.execute(s->f.apply(Choice.LEVEL,f.owner,f.id));
            f.assertChoice(Choice.LEVEL,level);assertThat(level.muted()).isFalse();
            var after=f.tx.execute(s->f.apply(Choice.MUTE,f.owner,f.id));
            f.assertChoice(Choice.LEVEL,after);f.assertChoice(Choice.MUTE,after);
        }
    }

    private static void await(CountDownLatch latch){
        try{if(!latch.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID(), other=UUID.randomUUID();
        final List<UUID> ids=new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final jakarta.persistence.EntityManager em;
        final TransactionTemplate tx;
        final ConversationService service;
        final UUID id;
        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(ConversationEntity.class)
                .addAnnotatedClass(ParticipantEntity.class).addAnnotatedClass(MessageEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            tx=new TransactionTemplate(manager);
            em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            var conversations=factory.getRepository(ConversationRepository.class);
            var participants=factory.getRepository(ParticipantRepository.class);
            var messages=factory.getRepository(MessageRepository.class);
            var requests=mock(MessageRequestRepository.class);
            var privacy=mock(PrivacyDecisionService.class);
            var graph=mock(SocialGraph.class);
            var account=mock(AccountDirectory.class);
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            var projector=new ConversationProjector(conversations,participants,messages,requests,mock(ReceiptStore.class),
                    account,mock(MediaAccess.class),mock(ViewerReactions.class),privacy,mock(MessageAttachmentStore.class),
                    graph,new HiddenMessageStore(jdbc),clock);
            service=new ConversationService(conversations,participants,messages,requests,
                    new ConversationMembership(conversations,participants),projector,privacy,graph,account,
                    mock(RateLimiter.class),mock(DomainEventPublisher.class),clock,PropertiesFixture.defaults());
            id=seed();
        }
        UUID seed(){
            UUID id=UUID.randomUUID();ids.add(id);
            tx.executeWithoutResult(s -> {
                em.persist(ConversationEntity.group(id,"Settings fixture",owner,NOW));em.flush();
                em.persist(ParticipantEntity.admin(id,owner,NOW));
                em.persist(ParticipantEntity.member(id,other,NOW));
            });
            return id;
        }
        com.nexora.messaging.api.ConversationView apply(Choice choice,UUID actor,UUID conversation){
            return switch(choice){
                case MUTE -> service.mute(principal(actor),conversation,UNTIL);
                case LEVEL -> service.setNotificationLevel(principal(actor),conversation,ParticipantEntity.NotificationLevel.MENTIONS);
            };
        }
        com.nexora.messaging.api.ConversationView read(UUID actor,UUID conversation){
            return tx.execute(s->service.get(principal(actor),conversation));
        }
        void assertChoice(Choice choice,com.nexora.messaging.api.ConversationView view){
            switch(choice){
                case MUTE -> {assertThat(view.muted()).isTrue();assertThat(view.mutedUntil()).isEqualTo(UNTIL);}
                case LEVEL -> assertThat(view.notificationLevel()).isEqualTo("MENTIONS");
            }
        }
        @Override public void close(){
            emf.close();
            ids.forEach(id->jdbc.update("DELETE FROM messaging_conversation WHERE id=?",id));
        }
    }

    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
