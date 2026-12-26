package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.api.CommunityRuleView;
import com.nexora.communities.infrastructure.*;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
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

/** Isolated durable rule citation numbering, cap and current moderator authorization. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityRuleNumberDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void removedHighestNeverReusedAndOtherCommunityIndependent() {
        try (var f = new Fixture()) {
            UUID c = f.community(), other = f.community();
            var first = f.add(f.owner, c, "First");
            var second = f.add(f.owner, c, "Second");
            assertThat(first.sortOrder()).isEqualTo(1);
            assertThat(second.sortOrder()).isEqualTo(2);
            f.tx.executeWithoutResult(s -> f.service.removeRule(f.owner, c, second.id()));
            assertThat(f.add(f.owner, c, "Third").sortOrder()).isEqualTo(3);
            assertThat(f.add(f.owner, other, "Other").sortOrder()).isEqualTo(1);
            assertThat(f.numbers(c)).containsExactly(1, 3);
            assertThat(f.highWater(c)).isEqualTo(3);
            assertThatThrownBy(() -> f.tx.execute(s -> f.service.updateRule(f.owner, other,
                    first.id(), "Not the selected rule", null))).isInstanceOf(NexoraException.class);
        }
    }

    @Test void twoModeratorsAtCapGetOneCommittedRule() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community();
            NexoraPrincipal moderator = f.moderator(c);
            for (int i = 0; i < 19; i++) f.add(f.owner, c, "Rule " + i);
            var start = new CountDownLatch(1);
            Callable<Boolean> owner = () -> attempt(start, () -> f.add(f.owner, c, "Owner"));
            Callable<Boolean> mod = () -> attempt(start, () -> f.add(moderator, c, "Moderator"));
            var a = pool.submit(owner);
            var b = pool.submit(mod);
            start.countDown();
            assertThat(List.of(a.get(30, TimeUnit.SECONDS), b.get(30, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            assertThat(f.numbers(c)).hasSize(20).doesNotHaveDuplicates();
            assertThat(f.highWater(c)).isEqualTo(20);
        }
    }

    @Test void staleModeratorRevocationRefusesRuleMutation() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community();
            NexoraPrincipal moderator = f.moderator(c);
            var loaded = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                Object result = call.callRealMethod();
                loaded.countDown();
                await(release);
                return result;
            }).when(f.authority).requireModerator(eq(moderator), eq(c));
            var stale = pool.submit(() -> f.add(moderator, c, "Stale"));
            try {
                assertThat(loaded.await(20, TimeUnit.SECONDS)).isTrue();
                f.jdbc.update("UPDATE communities_membership SET community_role='MEMBER' WHERE community_id=? AND user_id=?",
                        c, moderator.userId());
                release.countDown();
                assertThatThrownBy(() -> stale.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOf(NexoraException.class));
                assertThat(f.numbers(c)).isEmpty();
                assertThat(f.highWater(c)).isZero();
            } finally {
                release.countDown();
            }
        }
    }

    @Test void lifetimeExhaustionAndRollbackDoNotWrapOrAdvance() {
        try (var f = new Fixture()) {
            UUID c = f.community();
            assertThatThrownBy(() -> f.tx.executeWithoutResult(s -> {
                f.service.addRule(f.owner, c, "Rolled back", null);
                throw new IllegalStateException("synthetic rollback");
            })).isInstanceOf(IllegalStateException.class);
            assertThat(f.highWater(c)).isZero();
            assertThat(f.numbers(c)).isEmpty();
            f.jdbc.update("UPDATE communities_community SET rule_number_high_water=32766 WHERE id=?", c);
            assertThat(f.add(f.owner, c, "Last").sortOrder()).isEqualTo(32767);
            assertThatThrownBy(() -> f.add(f.owner, c, "Exhausted")).isInstanceOf(NexoraException.class);
            assertThat(f.numbers(c)).containsExactly(32767);
            assertThat(f.highWater(c)).isEqualTo(32767);
        }
    }

    private static boolean attempt(CountDownLatch start, Runnable action) {
        await(start);
        try {
            action.run();
            return true;
        } catch (NexoraException e) {
            assertThat(e.code()).isEqualTo(com.nexora.platform.error.ErrorCode.VALIDATION_FAILED);
            return false;
        }
    }

    private static void await(CountDownLatch gate) {
        try {
            if (!gate.await(20, TimeUnit.SECONDS)) throw new AssertionError("gate timed out");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final NexoraPrincipal owner = principal(UUID.randomUUID());
        final List<UUID> ids = new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final CommunityAuthority authority;
        final CommunityContentService service;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(BanEntity.class)
                    .addAnnotatedClass(RuleEntity.class).addAnnotatedClass(AnnouncementEntity.class)
                    .addAnnotatedClass(ModerationLogEntity.class);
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
            authority = spy(new CommunityAuthority(communities, memberships, factory.getRepository(BanRepository.class), clock));
            var logs = factory.getRepository(ModerationLogRepository.class);
            service = new CommunityContentService(factory.getRepository(RuleRepository.class),
                    factory.getRepository(AnnouncementRepository.class), logs, authority,
                    mock(CommunityProjector.class), new CommunityModerationLog(logs, clock),
                    mock(PrivacyDecisionService.class), clock);
        }

        UUID community() {
            UUID id = UUID.randomUUID();
            ids.add(id);
            tx.executeWithoutResult(s -> {
                communities.saveAndFlush(CommunityEntity.create(id, "fixture-" + id, "Fixture", null,
                        CommunityVisibility.PUBLIC, null, owner.userId(), false, false, true, NOW));
                memberships.save(MembershipEntity.owner(id, owner.userId(), NOW));
            });
            return id;
        }

        NexoraPrincipal moderator(UUID c) {
            NexoraPrincipal actor = principal(UUID.randomUUID());
            tx.executeWithoutResult(s -> {
                var membership = MembershipEntity.member(c, actor.userId(), NOW);
                membership.assignRole(CommunityRole.MODERATOR);
                memberships.save(membership);
            });
            return actor;
        }

        CommunityRuleView add(NexoraPrincipal actor, UUID c, String title) {
            return tx.execute(s -> service.addRule(actor, c, title, null));
        }

        List<Integer> numbers(UUID c) {
            return jdbc.queryForList("SELECT sort_order::integer FROM communities_rule WHERE community_id=? ORDER BY sort_order",
                    Integer.class, c);
        }

        int highWater(UUID c) {
            return jdbc.queryForObject("SELECT rule_number_high_water FROM communities_community WHERE id=?",
                    Integer.class, c);
        }

        @Override public void close() {
            for (UUID id : ids) jdbc.update("DELETE FROM communities_community WHERE id=?", id);
            emf.close();
        }
    }
}
