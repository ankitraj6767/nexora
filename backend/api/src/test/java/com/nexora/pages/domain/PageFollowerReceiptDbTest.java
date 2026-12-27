package com.nexora.pages.domain;

import com.nexora.identity.domain.CurrentRoleAuthorityService;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageState;
import com.nexora.pages.api.PageView;
import com.nexora.pages.infrastructure.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.api.ProfileSummaries;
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
import static org.mockito.Mockito.*;

/** Synthetic real follower-edge desired-state receipts, current page standing and transactional counts/events. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PageFollowerReceiptDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void simultaneousSameActorFollowIsOneEdgeCountBudgetAndEvent() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                var result=f.service.follow(f.actor,f.page);
                held.countDown();await(release);return result;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->f.follow(f.actor));
                assertThatThrownBy(()->second.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertReceipt(first.get(30,TimeUnit.SECONDS),f.page,true,1);
                assertReceipt(second.get(30,TimeUnit.SECONDS),f.page,true,1);
                assertThat(f.edges()).isOne();
                assertThat(f.count()).isOne();
                assertThat(f.followEvents()).isOne();
                verify(f.rate,times(1)).consumeOrThrow(RateLimitPolicy.FOLLOW_WRITE_DAILY,RateLimiter.userKey(f.actor.userId()));
            }finally{release.countDown();}
        }
    }

    @Test void duplicateUnfollowDoesNotDecrementAnotherFollowersCount() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.follow(f.actor);f.follow(f.other);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                var result=f.service.unfollow(f.actor,f.page);
                held.countDown();await(release);return result;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->f.unfollow(f.actor));
                assertThatThrownBy(()->second.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertReceipt(first.get(30,TimeUnit.SECONDS),f.page,false,1);
                assertReceipt(second.get(30,TimeUnit.SECONDS),f.page,false,1);
                assertThat(f.edges()).isOne();
                assertThat(f.count()).isOne();
                assertThat(f.has(f.other.userId())).isTrue();
                assertThat(f.followEvents()).isEqualTo(2);
            }finally{release.countDown();}
        }
    }

    @Test void distinctFollowersRetainBothIndependentEdgesAndCounter() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                var result=f.service.follow(f.actor,f.page);
                held.countDown();await(release);return result;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->f.follow(f.other));
                assertThatThrownBy(()->second.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertReceipt(first.get(30,TimeUnit.SECONDS),f.page,true,1);
                assertReceipt(second.get(30,TimeUnit.SECONDS),f.page,true,2);
                assertThat(f.edges()).isEqualTo(2);
                assertThat(f.count()).isEqualTo(2);
                assertThat(f.followEvents()).isEqualTo(2);
            }finally{release.countDown();}
        }
    }

    @Test void unpublishWinningAfterInitialReadRefusesNewFollowEvenForPageRoleHolder() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var read=new CountDownLatch(1);var release=new CountDownLatch(1);
            doAnswer(call->{
                Object result=call.callRealMethod();
                read.countDown();await(release);return result;
            }).when(f.authority).resolve(f.actor,f.page);
            var stale=pool.submit(()->f.follow(f.actor));
            try{
                assertThat(read.await(20,TimeUnit.SECONDS)).isTrue();
                assertThat(f.tx.execute(s->f.service.setState(f.owner,f.page,PageState.UNPUBLISHED)).state())
                        .isEqualTo(PageState.UNPUBLISHED);
                release.countDown();
                assertThatThrownBy(()->stale.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.PAGE_NOT_FOUND)));
                assertThat(f.edges()).isZero();
                assertThat(f.count()).isZero();
                assertThat(f.followEvents()).isZero();
                verify(f.rate,never()).consumeOrThrow(RateLimitPolicy.FOLLOW_WRITE_DAILY,RateLimiter.userKey(f.actor.userId()));
            }finally{release.countDown();}
        }
    }

    @Test void followWinningBeforeUnpublishKeepsCommittedReceiptAndExistingFollower() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                var result=f.service.follow(f.actor,f.page);
                held.countDown();await(release);return result;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var unpublished=pool.submit(()->f.tx.execute(s->f.service.setState(f.owner,f.page,PageState.UNPUBLISHED)));
                assertThatThrownBy(()->unpublished.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                var receipt=first.get(30,TimeUnit.SECONDS);
                assertReceipt(receipt,f.page,true,1);
                assertThat(receipt.state()).isEqualTo(PageState.PUBLISHED);
                assertThat(unpublished.get(30,TimeUnit.SECONDS).state()).isEqualTo(PageState.UNPUBLISHED);
                assertThat(f.edges()).isOne();
                assertThat(f.count()).isOne();
                assertThat(f.followEvents()).isOne();
            }finally{release.countDown();}
        }
    }

    private static void assertReceipt(PageView view,UUID page,boolean follows,int count){
        assertThat(view.id()).isEqualTo(page);
        assertThat(view.viewerFollows()).isEqualTo(follows);
        assertThat(view.followerCount()).isEqualTo(count);
    }

    private static void await(CountDownLatch gate){
        try{if(!gate.await(25,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }

    private static NexoraPrincipal principal(){
        return new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable{
        final UUID page=UUID.randomUUID();
        final NexoraPrincipal owner=principal(),actor=principal(),other=principal();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PageService service;
        final PageAuthority authority;
        final RateLimiter rate=mock(RateLimiter.class);

        Fixture(){
            var ds=ThrowawayPostgres.dataSource();
            jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(PageEntity.class).addAnnotatedClass(PageRoleEntity.class)
                    .addAnnotatedClass(PageFollowerEntity.class).addAnnotatedClass(VerificationRequestEntity.class)
                    .addAnnotatedClass(OutboxEvent.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var pages=factory.getRepository(PageRepository.class);
            var roles=factory.getRepository(PageRoleRepository.class);
            var followers=factory.getRepository(PageFollowerRepository.class);
            var verifications=factory.getRepository(VerificationRequestRepository.class);
            var props=PropertiesFixture.defaults();
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            authority=spy(new PageAuthority(pages,roles));
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            service=new PageService(pages,roles,followers,verifications,authority,
                    new PageProjector(roles,followers,mock(ProfileSummaries.class)),rate,events,
                    new SignedCursor(props,clock),props,new ObjectMapper(),clock,new CurrentRoleAuthorityService(jdbc,clock));
            tx.executeWithoutResult(s->{
                var row=PageEntity.create(page,"fixture-"+page,"Synthetic page","Creator",null,owner.userId(),NOW);
                row.transitionTo(PageState.PUBLISHED);
                pages.saveAndFlush(row);
                roles.save(PageRoleEntity.founder(page,owner.userId(),NOW));
                roles.save(PageRoleEntity.of(page,actor.userId(),PageRole.ADMIN,owner.userId(),NOW));
            });
        }

        PageView follow(NexoraPrincipal viewer){return tx.execute(s->service.follow(viewer,page));}
        PageView unfollow(NexoraPrincipal viewer){return tx.execute(s->service.unfollow(viewer,page));}
        int edges(){return jdbc.queryForObject("SELECT count(*) FROM pages_follower WHERE page_id=?",Integer.class,page);}
        int count(){return jdbc.queryForObject("SELECT follower_count FROM pages_page WHERE id=?",Integer.class,page);}
        boolean has(UUID viewer){return jdbc.queryForObject("SELECT count(*)>0 FROM pages_follower WHERE page_id=? AND user_id=?",
                Boolean.class,page,viewer);}
        int followEvents(){return jdbc.queryForObject("""
                SELECT count(*) FROM platform_outbox_event WHERE event_type='pages.PageFollowed' AND payload->>'pageId'=?
                """,Integer.class,page.toString());}

        @Override public void close(){
            jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'pageId'=?",page.toString());
            jdbc.update("DELETE FROM pages_page WHERE id=?",page);
            emf.close();
        }
    }
}
