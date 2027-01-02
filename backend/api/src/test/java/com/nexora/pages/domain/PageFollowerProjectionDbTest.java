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
import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Ordinary Page reads during committed follow/unfollow changes on a disposable PostgreSQL fixture. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PageFollowerProjectionDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void detailReadsFollowAndCountFromOneSnapshot() throws Exception { detail(false); }
    @Test void detailReadsUnfollowAndCountFromOneSnapshot() throws Exception { detail(true); }
    @Test void discoveryReadsFollowAndCountFromOneSnapshot() throws Exception { discovery(false); }
    @Test void discoveryReadsUnfollowAndCountFromOneSnapshot() throws Exception { discovery(true); }

    private static void detail(boolean unfollow) throws Exception {
        try (var f = new Fixture(); var pool = Executors.newSingleThreadExecutor()) {
            if (unfollow) f.follow(f.actor);
            var read = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var first = new AtomicBoolean(true);
            doAnswer(call -> {
                if (first.getAndSet(false)) {
                    PageAuthority.Resolved selected = call.getArgument(1);
                    assertThat(selected.page().getFollowerCount()).isEqualTo(unfollow ? 1 : 0);
                    read.countDown();
                    await(release);
                }
                return call.callRealMethod();
            }).when(f.projector).project(eq(f.actor), any(PageAuthority.Resolved.class));

            var reading = pool.submit(() -> f.tx.execute(s -> f.service.get(f.actor, f.page)));
            try {
                assertThat(read.await(20, TimeUnit.SECONDS)).isTrue();
                var writer = unfollow ? f.unfollow(f.actor) : f.follow(f.actor);
                assertReceipt(writer, f.page, !unfollow, unfollow ? 0 : 1);
                release.countDown();
                assertReceipt(reading.get(30, TimeUnit.SECONDS), f.page, !unfollow, unfollow ? 0 : 1);
                assertReceipt(f.tx.execute(s -> f.service.get(f.actor, f.page)), f.page,
                        !unfollow, unfollow ? 0 : 1);
            } finally {
                release.countDown();
            }
        }
    }

    private static void discovery(boolean unfollow) throws Exception {
        try (var f = new Fixture(); var pool = Executors.newSingleThreadExecutor()) {
            if (unfollow) f.follow(f.actor);
            var read = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                List<PageEntity> selected = call.getArgument(1);
                assertThat(selected).singleElement().satisfies(page -> {
                    assertThat(page.getId()).isEqualTo(f.page);
                    assertThat(page.getFollowerCount()).isEqualTo(unfollow ? 1 : 0);
                });
                read.countDown();
                await(release);
                return call.callRealMethod();
            }).when(f.projector).projectAll(eq(f.actor), anyList());
            var reading = pool.submit(() -> f.tx.execute(s -> f.service.discover(f.actor, f.category, 20, null)));
            try {
                assertThat(read.await(20, TimeUnit.SECONDS)).isTrue();
                var writer = unfollow ? f.unfollow(f.actor) : f.follow(f.actor);
                assertReceipt(writer, f.page, !unfollow, unfollow ? 0 : 1);
                release.countDown();
                var result = reading.get(30, TimeUnit.SECONDS);
                assertThat(result.items()).singleElement().satisfies(view ->
                        assertReceipt(view, f.page, !unfollow, unfollow ? 0 : 1));
                assertThat(result.nextCursor()).isNull();
            } finally {
                release.countDown();
            }
        }
    }

    @Test void anonymousAndIndependentFollowerCountsAreHonest() {
        try (var f = new Fixture()) {
            assertReceipt(f.follow(f.other), f.page, true, 1);
            var anonymous = f.tx.execute(s -> f.service.get(null, f.page));
            assertReceipt(anonymous, f.page, false, 1);
            var list = f.tx.execute(s -> f.service.discover(null, f.category, 20, null));
            assertThat(list.items()).singleElement().satisfies(view -> assertReceipt(view, f.page, false, 1));
            var own = f.tx.execute(s -> f.service.get(f.actor, f.page));
            assertReceipt(own, f.page, false, 1);
            assertReceipt(f.follow(f.actor), f.page, true, 2);
            assertReceipt(f.tx.execute(s -> f.service.get(f.other, f.page)), f.page, true, 2);
            assertReceipt(f.unfollow(f.actor), f.page, false, 1);
            assertReceipt(f.tx.execute(s -> f.service.get(f.other, f.page)), f.page, true, 1);
            var ownerView = f.tx.execute(s -> f.service.get(f.owner, f.page));
            assertThat(ownerView.viewerRole()).isEqualTo(PageRole.ADMIN);
            assertReceipt(ownerView, f.page, false, 1);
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
        final String category="fixture-"+page;
        final NexoraPrincipal owner=principal(),actor=principal(),other=principal();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PageService service;
        final PageAuthority authority;
        final PageProjector projector;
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
            authority=new PageAuthority(pages,roles);
            projector=spy(new PageProjector(roles,followers,mock(ProfileSummaries.class)));
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            service=new PageService(pages,roles,followers,verifications,authority,
                    projector,rate,events,
                    new SignedCursor(props,clock),props,new ObjectMapper(),clock,new CurrentRoleAuthorityService(jdbc,clock));
            tx.executeWithoutResult(s->{
                var row=PageEntity.create(page,"fixture-"+page,"Synthetic page",category,null,owner.userId(),NOW);
                row.transitionTo(PageState.PUBLISHED);
                pages.saveAndFlush(row);
                roles.save(PageRoleEntity.founder(page,owner.userId(),NOW));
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
