package com.nexora.pages.domain;

import com.nexora.identity.domain.CurrentRoleAuthorityService;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageState;
import com.nexora.pages.api.PageView;
import com.nexora.pages.infrastructure.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.persistence.TableEraser;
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

/** Synthetic actual page follower erasure counts while unrelated desired-state edges commit. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PageFollowerErasureDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void committedFollowWhileErasureRecountsDoesNotLoseTheNewFollower() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.follow(f.other);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.follow(f.actor,f.page);
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var deleting=f.watchOwnDelete(f.other);
                var erased=pool.submit(()->f.erase(f.other));
                assertThat(deleting.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(()->erased.get(1,TimeUnit.SECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30,TimeUnit.SECONDS).viewerFollows()).isTrue();
                assertThat(erased.get(30,TimeUnit.SECONDS)).isOne();
                assertThat(f.edges()).isOne();
                assertThat(f.has(f.actor.userId())).isTrue();
                assertThat(f.has(f.other.userId())).isFalse();
                assertThat(f.count()).isOne();
                assertThat(f.erase(f.other)).isZero();
                assertThat(f.count()).isOne();
            }finally{release.countDown();}
        }
    }

    @Test void erasureFirstAndSubsequentGenuineFollowKeepOneEdgeAndCount() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.follow(f.other);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                int result=f.erasure.erase(f.other.userId()).rowsRemoved();
                held.countDown();await(release);return result;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var following=pool.submit(()->f.follow(f.actor));
                assertThatThrownBy(()->following.get(1,TimeUnit.SECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30,TimeUnit.SECONDS)).isOne();
                assertThat(following.get(30,TimeUnit.SECONDS).followerCount()).isOne();
                assertThat(f.edges()).isOne();
                assertThat(f.count()).isOne();
            }finally{release.countDown();}
        }
    }

    @Test void twoDistinctErasuresDoNotLeaveAStalePositiveCount() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.follow(f.other);f.follow(f.third);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                int result=f.erasure.erase(f.other.userId()).rowsRemoved();
                held.countDown();await(release);return result;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var deleting=f.watchOwnDelete(f.third);
                var erased=pool.submit(()->f.erase(f.third));
                assertThat(deleting.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(()->erased.get(1,TimeUnit.SECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30,TimeUnit.SECONDS)).isOne();
                assertThat(erased.get(30,TimeUnit.SECONDS)).isOne();
                assertThat(f.edges()).isZero();
                assertThat(f.count()).isZero();
            }finally{release.countDown();}
        }
    }

    @Test void concurrentOwnEdgeErasuresAcrossTwoPagesRetainBothExactCounts() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.createSecondPage();
            f.follow(f.other);f.follow(f.third);
            f.tx.execute(s->f.service.follow(f.other,f.secondPage));
            f.tx.execute(s->f.service.follow(f.third,f.secondPage));
            var deleted=new CountDownLatch(2);var release=new CountDownLatch(1);
            for(var viewer:List.of(f.other,f.third)){
                doAnswer(call->{
                    Object result=call.callRealMethod();
                    deleted.countDown();await(release);return result;
                }).when(f.tableEraser).eraseBy("pages_follower","user_id",viewer.userId());
            }
            var first=pool.submit(()->f.erase(f.other));
            var second=pool.submit(()->f.erase(f.third));
            try{
                assertThat(deleted.await(20,TimeUnit.SECONDS)).isTrue();
                release.countDown();
                assertThat(first.get(30,TimeUnit.SECONDS)).isEqualTo(2);
                assertThat(second.get(30,TimeUnit.SECONDS)).isEqualTo(2);
                assertThat(f.edges()).isZero();
                assertThat(f.count()).isZero();
                assertThat(f.jdbc.queryForObject("SELECT count(*) FROM pages_follower WHERE page_id=?",Integer.class,f.secondPage)).isZero();
                assertThat(f.jdbc.queryForObject("SELECT follower_count FROM pages_page WHERE id=?",Integer.class,f.secondPage)).isZero();
            }finally{release.countDown();}
        }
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
        final UUID page=UUID.randomUUID(),secondPage=UUID.randomUUID();
        final NexoraPrincipal owner=principal(),actor=principal(),other=principal(),third=principal();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PageService service;
        final PageAuthority authority;
        final PagesAccountErasure erasure;
        final TableEraser tableEraser;
        final PageRepository pages;
        final PageRoleRepository roles;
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
            pages=factory.getRepository(PageRepository.class);
            roles=factory.getRepository(PageRoleRepository.class);
            var followers=factory.getRepository(PageFollowerRepository.class);
            var verifications=factory.getRepository(VerificationRequestRepository.class);
            var props=PropertiesFixture.defaults();
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            authority=spy(new PageAuthority(pages,roles));
            tableEraser=spy(new TableEraser(jdbc));
            erasure=new PagesAccountErasure(pages,roles,followers,tableEraser,clock);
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

        void createSecondPage(){
            tx.executeWithoutResult(s->{
                var row=PageEntity.create(secondPage,"fixture-"+secondPage,"Synthetic second page","Creator",null,owner.userId(),NOW);
                row.transitionTo(PageState.PUBLISHED);
                pages.saveAndFlush(row);
                roles.save(PageRoleEntity.founder(secondPage,owner.userId(),NOW));
            });
        }
        CountDownLatch watchOwnDelete(NexoraPrincipal viewer){
            var deleted=new CountDownLatch(1);
            doAnswer(call->{
                Object result=call.callRealMethod();
                deleted.countDown();return result;
            }).when(tableEraser).eraseBy("pages_follower","user_id",viewer.userId());
            return deleted;
        }
        int erase(NexoraPrincipal viewer){return tx.execute(s->erasure.erase(viewer.userId())).rowsRemoved();}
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
            jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'pageId'=?",secondPage.toString());
            jdbc.update("DELETE FROM pages_page WHERE id=?",secondPage);
            emf.close();
        }
    }
}
