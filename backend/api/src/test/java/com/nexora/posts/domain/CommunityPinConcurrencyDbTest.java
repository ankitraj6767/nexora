package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.domain.*;
import com.nexora.communities.infrastructure.*;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.CommunityPinRepository;
import com.nexora.posts.infrastructure.PostRepository;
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

/** Real synthetic pin rows, actual scoped role/target state and transactional moderation log. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityPinConcurrencyDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void twoModeratorsAtCapCommitExactlyOneAdditionalPin() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID one = f.post(), two = f.post(), three = f.post(), four = f.post();
            f.pin(f.owner, one); f.pin(f.owner, two);
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var first = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                f.service.pin(f.mod, f.community, three);
                held.countDown(); await(release);
            }));
            try {
                assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                var second = pool.submit(() -> f.pin(f.other, four));
                assertThatThrownBy(() -> second.get(500, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                first.get(30, TimeUnit.SECONDS);
                reject(second, ErrorCode.VALIDATION_FAILED);
                assertThat(f.count()).isEqualTo(3);
                assertThat(f.logs("POST_PINNED")).isEqualTo(3);
            } finally { release.countDown(); }
        }
    }

    @Test void duplicatePinAndUnpinBothReturnIdempotentlyWithoutSecondLog() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID post = f.post();
            for (boolean unpin : List.of(false, true)) {
                var held = new CountDownLatch(1);
                var release = new CountDownLatch(1);
                var first = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                    if (unpin) f.service.unpin(f.mod, f.community, post);
                    else f.service.pin(f.mod, f.community, post);
                    held.countDown(); await(release);
                }));
                try {
                    assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                    var second = pool.submit(() -> {
                        if (unpin) f.unpin(f.other, post); else f.pin(f.other, post);
                    });
                    assertThatThrownBy(() -> second.get(500, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                    release.countDown();
                    first.get(30, TimeUnit.SECONDS);
                    second.get(30, TimeUnit.SECONDS);
                    assertThat(f.count()).isEqualTo(unpin ? 0 : 1);
                } finally { release.countDown(); }
            }
            assertThat(f.logs("POST_PINNED")).isOne();
            assertThat(f.logs("POST_UNPINNED")).isOne();
        }
    }

    @Test void staleModeratorCannotPinAfterRoleLoss() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID post = f.post();
            var read = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                Object result = call.callRealMethod();
                read.countDown(); await(release); return result;
            }).when(f.access).roleOf(f.community, f.mod.userId());
            var stale = pool.submit(() -> f.pin(f.mod, post));
            try {
                assertThat(read.await(20, TimeUnit.SECONDS)).isTrue();
                f.demote();
                release.countDown();
                reject(stale, ErrorCode.FORBIDDEN);
                assertThat(f.count()).isZero();
                assertThat(f.logs("POST_PINNED")).isZero();
            } finally { release.countDown(); }
        }
    }

    @Test void staleModeratorCannotUnpinAfterRoleLoss() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID post = f.post();
            f.pin(f.owner, post);
            var read = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                Object result = call.callRealMethod();
                read.countDown(); await(release); return result;
            }).when(f.access).roleOf(f.community, f.mod.userId());
            var stale = pool.submit(() -> f.unpin(f.mod, post));
            try {
                assertThat(read.await(20, TimeUnit.SECONDS)).isTrue();
                f.demote();
                release.countDown();
                reject(stale, ErrorCode.FORBIDDEN);
                assertThat(f.count()).isOne();
                assertThat(f.logs("POST_UNPINNED")).isZero();
            } finally { release.countDown(); }
        }
    }

    private static void reject(Future<?> future, ErrorCode expected) {
        assertThatThrownBy(() -> future.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOfSatisfying(
                        NexoraException.class, n -> assertThat(n.code()).isEqualTo(expected)));
    }

    private static void await(CountDownLatch gate) {
        try {
            if (!gate.await(25, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID community = UUID.randomUUID();
        final NexoraPrincipal owner = principal(), mod = principal(), other = principal();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final CommunityAccessImpl access;
        final CommunityPinService service;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(BanEntity.class)
                    .addAnnotatedClass(ModerationLogEntity.class).addAnnotatedClass(PostEntity.class)
                    .addAnnotatedClass(CommunityPinEntity.class).addAnnotatedClass(PostEntityRef.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            communities = factory.getRepository(CommunityRepository.class);
            memberships = factory.getRepository(MembershipRepository.class);
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            access = spy(new CommunityAccessImpl(communities, memberships, factory.getRepository(BanRepository.class), clock));
            var log = new CommunityModerationLog(factory.getRepository(ModerationLogRepository.class), clock);
            service = new CommunityPinService(factory.getRepository(CommunityPinRepository.class),
                    factory.getRepository(PostRepository.class), mock(PostService.class), access,
                    new CommunityModerationRecorderImpl(log), new CommunityPinProperties(3), clock);
            tx.executeWithoutResult(s -> {
                communities.saveAndFlush(CommunityEntity.create(community,"fixture-"+community,"Fixture",null,
                        CommunityVisibility.PUBLIC,null,owner.userId(),false,false,true,NOW));
                memberships.save(MembershipEntity.owner(community,owner.userId(),NOW));
                for (var actor : List.of(mod,other)) {
                    var member=MembershipEntity.member(community,actor.userId(),NOW);
                    member.assignRole(CommunityRole.MODERATOR);
                    memberships.save(member);
                }
            });
        }

        UUID post() {
            UUID id = UUID.randomUUID();
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,community_id,body,audience) VALUES (?,?,?,'Synthetic fixture','PUBLIC')
                    """,id,owner.userId(),community);
            return id;
        }

        void demote() {
            tx.executeWithoutResult(s -> {
                java.util.stream.Stream.of(owner.userId(),mod.userId()).sorted()
                        .forEach(id -> memberships.lockCurrentMembership(community,id));
                communities.lockCurrentOwner(community).orElseThrow();
                jdbc.update("UPDATE communities_membership SET community_role='MEMBER' WHERE community_id=? AND user_id=?",
                        community,mod.userId());
            });
        }

        void pin(NexoraPrincipal actor, UUID post) {
            tx.executeWithoutResult(s -> service.pin(actor,community,post));
        }

        void unpin(NexoraPrincipal actor, UUID post) {
            tx.executeWithoutResult(s -> service.unpin(actor,community,post));
        }

        int count(){
            return jdbc.queryForObject("SELECT count(*) FROM posts_community_pin WHERE community_id=?",Integer.class,community);
        }

        int logs(String action){
            return jdbc.queryForObject("SELECT count(*) FROM communities_moderation_log WHERE community_id=? AND action=?",
                    Integer.class,community,action);
        }

        @Override public void close(){
            jdbc.update("DELETE FROM posts_post WHERE community_id=?",community);
            jdbc.update("DELETE FROM communities_community WHERE id=?",community);
            emf.close();
        }
    }
}
