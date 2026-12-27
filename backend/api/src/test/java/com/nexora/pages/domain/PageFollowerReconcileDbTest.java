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
import static org.mockito.AdditionalAnswers.delegatesTo;

/** Synthetic actual correction receipts while follower and page authority mutations overlap. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PageFollowerReconcileDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void correctionAndFollowDoNotLoseEitherCount() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.seedDrift();
            var read=new CountDownLatch(1);var release=new CountDownLatch(1);
            f.holdCount(read,release);
            var correction=pool.submit(f::reconcile);
            try{
                assertThat(read.await(20,TimeUnit.SECONDS)).isTrue();
                var follow=pool.submit(()->f.follow(f.actor));
                try{follow.get(5,TimeUnit.SECONDS);}catch(TimeoutException expected){/* serialized */}
                release.countDown();
                assertThat(correction.get(30,TimeUnit.SECONDS)).isEqualTo(-9);
                assertThat(follow.get(30,TimeUnit.SECONDS).viewerFollows()).isTrue();
                assertThat(f.edges()).isEqualTo(2);
                assertThat(f.count()).isEqualTo(2);
            }finally{release.countDown();}
        }
    }

    @Test void correctionDoesNotRestoreOldPublicationState() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.seedDrift();
            var read=new CountDownLatch(1);var release=new CountDownLatch(1);
            f.holdCount(read,release);
            var correction=pool.submit(f::reconcile);
            try{
                assertThat(read.await(20,TimeUnit.SECONDS)).isTrue();
                var unpublished=pool.submit(()->f.tx.execute(s->f.service.setState(f.owner,f.page,PageState.UNPUBLISHED)));
                try{unpublished.get(5,TimeUnit.SECONDS);}catch(TimeoutException expected){/* serialized */}
                release.countDown();
                assertThat(correction.get(30,TimeUnit.SECONDS)).isEqualTo(-9);
                assertThat(unpublished.get(30,TimeUnit.SECONDS).state()).isEqualTo(PageState.UNPUBLISHED);
                assertThat(f.state()).isEqualTo("UNPUBLISHED");
                assertThat(f.count()).isOne();
            }finally{release.countDown();}
        }
    }

    @Test void currentAdminMutationSerializesWithRoleRevocation() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.seedDrift();
            var read=new CountDownLatch(1);var release=new CountDownLatch(1);
            f.holdCount(read,release);
            var correction=pool.submit(f::reconcile);
            try{
                assertThat(read.await(20,TimeUnit.SECONDS)).isTrue();
                var revoked=pool.submit(()->f.tx.executeWithoutResult(s->f.service.removeRole(f.owner,f.page,f.actor.userId())));
                assertThatThrownBy(()->revoked.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(correction.get(30,TimeUnit.SECONDS)).isEqualTo(-9);
                revoked.get(30,TimeUnit.SECONDS);
                assertThatThrownBy(f::reconcile).isInstanceOfSatisfying(NexoraException.class,
                        n->assertThat(n.code()).isEqualTo(ErrorCode.FORBIDDEN));
                assertThat(f.count()).isOne();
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
        final UUID page=UUID.randomUUID();
        final NexoraPrincipal owner=principal(),actor=principal(),other=principal();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PageService service;
        final PageAuthority authority;
        final PageInsightsService insights;
        final PageFollowerRepository followers;
        final PageFollowerRepository actualFollowers;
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
            actualFollowers=factory.getRepository(PageFollowerRepository.class);
            followers=mock(PageFollowerRepository.class,delegatesTo(actualFollowers));
            var verifications=factory.getRepository(VerificationRequestRepository.class);
            var props=PropertiesFixture.defaults();
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            authority=spy(new PageAuthority(pages,roles));
            insights=new PageInsightsService(authority,followers,clock);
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

        int reconcile(){return tx.execute(s->insights.reconcileFollowerCount(actor,page));}
        void seedDrift(){
            follow(other);
            jdbc.update("UPDATE pages_page SET follower_count=10 WHERE id=?",page);
        }
        String state(){return jdbc.queryForObject("SELECT state FROM pages_page WHERE id=?",String.class,page);}
        void holdCount(CountDownLatch read,CountDownLatch release){
            doAnswer(call->{
                long result=actualFollowers.countByPage(page);
                read.countDown();await(release);return result;
            }).when(followers).countByPage(page);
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
