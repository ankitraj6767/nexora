package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.CommunityQuarantineStore;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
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

/** Actual synthetic community state, durable provenance and stale ORM update against disposable PostgreSQL. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityQuarantineProvenanceDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00.123456789Z");

    @Test void exactDecisionNeverReappliesAfterReversalAndCannotLiftNewAssociation() {
        try (var f = new Fixture()) {
            UUID c = f.community(false);
            UUID first = UUID.randomUUID(), firstCase = UUID.randomUUID();
            UUID second = UUID.randomUUID(), secondCase = UUID.randomUUID();
            assertThat(f.apply(c, f.owner, firstCase, first, NOW, 24)).isTrue();
            assertThat(f.apply(c, f.owner, firstCase, first, NOW, 24)).isFalse();
            assertThat(f.decision(c)).isEqualTo(first);
            assertThat(f.receiptEnd(first)).isNull();
            code(ErrorCode.CONFLICT, () -> f.apply(c, f.owner, firstCase, first, NOW, 168));
            code(ErrorCode.CONFLICT, () -> f.tx.execute(s -> f.store.apply(c,f.owner,firstCase,first,
                    NOW,NOW.plus(Duration.ofHours(24)),com.nexora.communities.api.CommunityQuarantine.PublicReasonCode.HARASSMENT_OR_BULLYING)));
            code(ErrorCode.CONFLICT, () -> f.apply(c, f.owner, secondCase, second, NOW, 24));
            assertThat(f.reverse(c, secondCase, first, NOW.plusSeconds(30))).isFalse();
            assertThat(f.reverse(c, firstCase, first, NOW.plusSeconds(30))).isTrue();
            assertThat(f.decision(c)).isNull();
            assertThat(f.receiptEnd(first)).isEqualTo("REVERSED");
            assertThat(f.apply(c, f.owner, firstCase, first, NOW, 24)).isFalse();
            assertThat(f.decision(c)).isNull();
            assertThat(f.apply(c, f.owner, secondCase, second, NOW.plusSeconds(60), 168)).isTrue();
            assertThat(f.reverse(c, firstCase, first, NOW.plusSeconds(90))).isFalse();
            assertThat(f.decision(c)).isEqualTo(second);
            assertThat(f.receiptCount(c)).isEqualTo(2);
        }
    }

    @Test void rollbackAndStaleOrdinaryOrmWriteCannotLoseOrInventQuarantine() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community(false), decision = UUID.randomUUID(), caseId = UUID.randomUUID();
            assertThatThrownBy(() -> f.tx.execute(s -> {
                f.store.apply(c, f.owner, caseId, decision, NOW, NOW.plus(Duration.ofHours(24)), com.nexora.communities.api.CommunityQuarantine.PublicReasonCode.SPAM);
                throw new IllegalStateException("Synthetic rollback");
            })).isInstanceOf(IllegalStateException.class);
            assertThat(f.receiptCount(c)).isZero();
            assertThat(f.decision(c)).isNull();

            var loaded = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var edit = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                var row = f.communities.findActiveById(c).orElseThrow();
                loaded.countDown(); await(release);
                row.rename("Ordinary edit");
            }));
            try {
                assertThat(loaded.await(20, TimeUnit.SECONDS)).isTrue();
                var apply = pool.submit(() -> f.apply(c, f.owner, caseId, decision, NOW, 24));
                assertThat(apply.get(30, TimeUnit.SECONDS)).isTrue();
                release.countDown();
                edit.get(30, TimeUnit.SECONDS);
                assertThat(f.decision(c)).isEqualTo(decision);
                assertThat(f.receiptCount(c)).isOne();
                assertThat(f.jdbc.queryForObject("SELECT name FROM communities_community WHERE id=?",
                        String.class, c)).isEqualTo("Ordinary edit");
                assertThat(f.current(c, NOW)).isTrue();
            } finally {
                release.countDown();
            }
        }
    }

    @Test void concurrentSameDecisionCommitsOneDurableReceipt() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community(false), decision = UUID.randomUUID(), caseId = UUID.randomUUID();
            var applied = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var first = pool.submit(() -> f.tx.execute(s -> {
                boolean result = f.store.apply(c, f.owner, caseId, decision, NOW, NOW.plus(Duration.ofHours(24)), com.nexora.communities.api.CommunityQuarantine.PublicReasonCode.SPAM);
                applied.countDown(); await(release); return result;
            }));
            try {
                assertThat(applied.await(20, TimeUnit.SECONDS)).isTrue();
                var retry = pool.submit(() -> f.apply(c, f.owner, caseId, decision, NOW, 24));
                assertThatThrownBy(() -> retry.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30, TimeUnit.SECONDS)).isTrue();
                assertThat(retry.get(30, TimeUnit.SECONDS)).isFalse();
                assertThat(f.receiptCount(c)).isOne();
                assertThat(f.decision(c)).isEqualTo(decision);
            } finally {
                release.countDown();
            }
        }
    }

    @Test void exactExpiryReadAndBoundedCleanupKeepLegacyIndefiniteAndRefuseOldReplay() {
        try (var f = new Fixture()) {
            UUID c = f.community(false), d = f.community(false), legacy = f.community(true);
            UUID cCase = UUID.randomUUID(), cDecision = UUID.randomUUID();
            UUID dCase = UUID.randomUUID(), dDecision = UUID.randomUUID();
            var end = NOW.plus(Duration.ofHours(24));
            assertThat(f.apply(c, f.owner, cCase, cDecision, NOW, 24)).isTrue();
            assertThat(f.apply(d, f.owner, dCase, dDecision, NOW.plusSeconds(1), 24)).isTrue();
            assertThat(f.current(c, end.minusMillis(1))).isTrue();
            assertThat(f.current(c, end)).isFalse();
            assertThat(f.current(d, end)).isTrue();
            assertThat(f.current(legacy, end.plus(Duration.ofDays(500)))).isTrue();

            assertThat(f.tx.<Integer>execute(s -> f.store.expireDue(end, 1))).isOne();
            assertThat(f.receiptEnd(cDecision)).isEqualTo("EXPIRED");
            assertThat(f.decision(c)).isNull();
            assertThat(f.decision(d)).isEqualTo(dDecision);
            assertThat(f.tx.<Integer>execute(s -> f.store.expireDue(end.plusSeconds(1), 1))).isOne();
            assertThat(f.receiptEnd(dDecision)).isEqualTo("EXPIRED");
            assertThat(f.tx.<Integer>execute(s -> f.store.expireDue(end.plusSeconds(1), 1))).isZero();
            assertThat(f.current(legacy, end)).isTrue();
            assertThat(f.apply(c, f.owner, cCase, cDecision, NOW, 24)).isFalse();
            assertThat(f.decision(c)).isNull();
            code(ErrorCode.CONFLICT, () -> f.apply(legacy, f.owner, UUID.randomUUID(), UUID.randomUUID(), end, 24));
        }
    }

    @Test void ownershipMissingDeletedAndCrossCommunityDecisionNeverChangeOtherRows() {
        try (var f = new Fixture()) {
            UUID c = f.community(false), other = f.community(false), deleted = f.community(false);
            UUID caseId = UUID.randomUUID(), decision = UUID.randomUUID();
            f.tx.executeWithoutResult(s -> f.communities.findActiveById(deleted).orElseThrow().softDelete(NOW));
            code(ErrorCode.CONFLICT, () -> f.apply(c, UUID.randomUUID(), caseId, decision, NOW, 24));
            code(ErrorCode.COMMUNITY_NOT_FOUND, () -> f.apply(UUID.randomUUID(), f.owner, caseId, decision, NOW, 24));
            code(ErrorCode.COMMUNITY_NOT_FOUND, () -> f.apply(deleted, f.owner, caseId, decision, NOW, 24));
            code(ErrorCode.VALIDATION_FAILED, () -> f.apply(c, f.owner, caseId, decision, NOW, 48));
            assertThat(f.receiptCount(c)).isZero();
            assertThat(f.apply(c, f.owner, caseId, decision, NOW, 24)).isTrue();
            code(ErrorCode.CONFLICT, () -> f.apply(other, f.owner, caseId, decision, NOW, 24));
            assertThat(f.decision(other)).isNull();
            assertThat(f.receiptCount(other)).isZero();
            assertThat(f.reverse(other, caseId, decision, NOW.plusSeconds(1))).isFalse();
            assertThat(f.decision(c)).isEqualTo(decision);
            // An old exact decision can expire without worker cleanup before a new one is approved.
            UUID next = UUID.randomUUID();
            assertThat(f.apply(c, f.owner, UUID.randomUUID(), next, NOW.plus(Duration.ofHours(24)), 24)).isTrue();
            assertThat(f.receiptEnd(decision)).isEqualTo("EXPIRED");
            assertThat(f.decision(c)).isEqualTo(next);
        }
    }

    private static void code(ErrorCode expected, Runnable op) {
        assertThatThrownBy(op::run).isInstanceOfSatisfying(NexoraException.class,
                error -> assertThat(error.code()).isEqualTo(expected));
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final List<UUID> ids = new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CommunityRepository communities;
        final CommunityQuarantineStore store;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(BanEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            communities = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf))
                    .getRepository(CommunityRepository.class);
            store = new CommunityQuarantineStore(jdbc);
        }

        UUID community(boolean legacy) {
            UUID id = UUID.randomUUID();
            ids.add(id);
            tx.executeWithoutResult(s -> {
                var row = CommunityEntity.create(id, "fixture-" + id, "Fixture", null,
                        CommunityVisibility.PUBLIC, null, owner, false, false, true, NOW);
                if (legacy) row.quarantine(NOW.minusSeconds(30), UUID.randomUUID());
                communities.save(row);
            });
            return id;
        }

        boolean apply(UUID c, UUID expectedOwner, UUID caseId, UUID decision, Instant at, int hours) {
            return Boolean.TRUE.equals(tx.execute(s -> store.apply(c, expectedOwner, caseId, decision,
                    at, at.plus(Duration.ofHours(hours)), com.nexora.communities.api.CommunityQuarantine.PublicReasonCode.SPAM)));
        }

        boolean reverse(UUID c, UUID caseId, UUID decision, Instant now) {
            return Boolean.TRUE.equals(tx.execute(s -> store.reverse(c, caseId, decision, now)));
        }

        boolean current(UUID c, Instant now) {
            return Boolean.TRUE.equals(tx.execute(s -> communities.findActiveById(c).orElseThrow().isQuarantinedAt(now)));
        }

        UUID decision(UUID c) {
            return jdbc.queryForObject("SELECT quarantine_decision_id FROM communities_community WHERE id=?", UUID.class, c);
        }

        String receiptEnd(UUID decision) {
            return jdbc.queryForObject("SELECT end_reason FROM communities_quarantine_receipt WHERE decision_id=?",
                    String.class, decision);
        }

        int receiptCount(UUID c) {
            return jdbc.queryForObject("SELECT count(*) FROM communities_quarantine_receipt WHERE community_id=?",
                    Integer.class, c);
        }

        @Override public void close() {
            for (UUID id : ids) jdbc.update("DELETE FROM communities_community WHERE id=? AND owner_id=?", id, owner);
            emf.close();
        }
    }
}
