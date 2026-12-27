package com.nexora.moderation.infrastructure;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.domain.AppealEntity;
import com.nexora.moderation.domain.CaseEntity;
import com.nexora.moderation.domain.CaseService;
import com.nexora.moderation.domain.DecisionEntity;
import com.nexora.moderation.domain.ReportEntity;
import com.nexora.moderation.domain.WellbeingService;
import com.nexora.moderation.domain.WellbeingService.Category;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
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

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

/** Actual disposable PostgreSQL preferences and existing real case claim query. No staff data. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class WellbeingOptOutDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T12:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    @Test
    void sameIntentPreservesExpiryAndGenerationAndOnlyExactCurrentOwnRemovalSucceeds() {
        var source = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(source);
        var store = new WellbeingOptOutStore(jdbc);
        var service = new WellbeingService(store, CLOCK);
        var tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        var actor = reviewer(true);
        var other = reviewer(true);
        var denied = reviewer(false);
        var category = Category.GRAPHIC_VIOLENCE;
        try {
            // A preexisting active temporary preference remains exactly as recorded; no API/UI
            // silently supplies a new expiry. The current generation is returned from the database.
            Instant expiry = NOW.plusSeconds(3600);
            var existing = tx.execute(status -> {
                store.lockReviewer(actor.userId());
                return store.optOut(actor.userId(), category.name(), expiry, NOW);
            });
            var repeated = tx.execute(status -> service.optOut(actor, category));
            assertThat(repeated.preferenceId()).isEqualTo(existing.preferenceId());
            assertThat(repeated.expiresAt()).isEqualTo(expiry);
            List<WellbeingService.PreferenceView> otherPreferences = tx.execute(status -> service.own(other));
            assertThat(otherPreferences).isEmpty();
            assertThatThrownBy(() -> tx.executeWithoutResult(status ->
                    service.optIn(other, category, existing.preferenceId())))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.CONFLICT));

            assertThatThrownBy(() -> tx.execute(status -> service.own(denied)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));
            assertThatThrownBy(() -> tx.execute(status -> service.optOut(denied, category)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));
            assertThatThrownBy(() -> tx.executeWithoutResult(status ->
                    service.optIn(denied, category, existing.preferenceId())))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));

            tx.executeWithoutResult(status -> service.optIn(actor, category, existing.preferenceId()));
            List<WellbeingService.PreferenceView> removedPreferences = tx.execute(status -> service.own(actor));
            assertThat(removedPreferences).isEmpty();
            var fresh = tx.execute(status -> service.optOut(actor, category));
            assertThat(fresh.preferenceId()).isNotEqualTo(existing.preferenceId());
            assertThat(fresh.expiresAt()).isNull();
            var repeatFresh = tx.execute(status -> service.optOut(actor, category));
            assertThat(repeatFresh).isEqualTo(fresh);
            assertThatThrownBy(() -> tx.executeWithoutResult(status ->
                    service.optIn(actor, category, existing.preferenceId())))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.CONFLICT));
            List<WellbeingService.PreferenceView> finalPreferences = tx.execute(status -> service.own(actor));
            assertThat(finalPreferences).containsExactly(fresh);
            assertThat(store.activeCategoriesFor(actor.userId(), NOW)).containsExactly(category.name());
            assertThat(store.activeCategoriesFor(other.userId(), NOW)).isEmpty();
        } finally {
            jdbc.update("DELETE FROM moderation_wellbeing_optout WHERE user_id IN (?, ?, ?)",
                    actor.userId(), other.userId(), denied.userId());
        }
    }

    @Test
    void committedOwnOptOutWinsConcurrentClaimAndExcludesExistingSummariesWithoutAutoRelease() throws Exception {
        var source = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(source);
        var store = new WellbeingOptOutStore(jdbc);
        var wellbeing = new WellbeingService(store, CLOCK);
        var actor = reviewer(true);
        var other = reviewer(true);
        List<UUID> ids = new ArrayList<>();
        var workers = Executors.newFixedThreadPool(2);
        CountDownLatch wrote = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        java.util.concurrent.atomic.AtomicInteger claimPid = new java.util.concurrent.atomic.AtomicInteger();
        var config = new Configuration().addAnnotatedClass(CaseEntity.class)
                .addAnnotatedClass(DecisionEntity.class).addAnnotatedClass(AppealEntity.class)
                .addAnnotatedClass(ReportEntity.class);
        config.getProperties().put("hibernate.connection.datasource", source);
        config.setProperty("hibernate.hbm2ddl.auto", "validate");
        try (EntityManagerFactory emf = config.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(source);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var cases = factory.getRepository(CaseRepository.class);
            var decisions = factory.getRepository(DecisionRepository.class);
            var service = new CaseService(cases, mock(ReportRepository.class), decisions,
                    mock(StrikeRepository.class), store, mock(AccountDirectory.class),
                    mock(ModerationQueryStore.class), mock(AuditRecorder.class), CLOCK);

            // Use the real community escalation queue, disjoint from the rank regression
            // fixtures in SEV_HIGH (which include intentionally higher-ranked cases).
            UUID current = fixture(jdbc, ids, "GRAPHIC_VIOLENCE", 100);
            tx.execute(status -> cases.findByIdForUpdate(current).orElseThrow().claim(actor.userId(), NOW));
            UUID excluded = fixture(jdbc, ids, "GRAPHIC_VIOLENCE", 100);
            UUID safe = fixture(jdbc, ids, "SPAM", 99);

            var saving = workers.submit(() -> tx.execute(status -> {
                var result = wellbeing.optOut(actor, Category.GRAPHIC_VIOLENCE);
                wrote.countDown();
                try {
                    if (!release.await(30, TimeUnit.SECONDS)) throw new AssertionError("Save not released");
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    throw new AssertionError(ex);
                }
                return result;
            }));
            assertThat(wrote.await(30, TimeUnit.SECONDS)).isTrue();
            var claiming = workers.submit(() -> tx.execute(status -> {
                claimPid.set(jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                return service.claimNext(actor, "COMMUNITY_ESCALATION");
            }));
            try {
                awaitAdvisoryWait(jdbc, claimPid);
                release.countDown();
                assertThat(saving.get(30, TimeUnit.SECONDS).category()).isEqualTo(Category.GRAPHIC_VIOLENCE);
                assertThat(claiming.get(30, TimeUnit.SECONDS)).isPresent().get()
                        .satisfies(receipt -> assertThat(receipt.detail().summary().caseId()).isEqualTo(safe));
            } finally {
                release.countDown();
            }
            // The persisted preference also scopes the count endpoint, without hiding another reviewer's work.
            var ownSummaries = tx.execute(status -> service.queueSummaries(actor));
            assertThat(ownSummaries)
                    .noneMatch(summary -> summary.queueName().equals("COMMUNITY_ESCALATION"));
            var otherSummaries = tx.execute(status -> service.queueSummaries(other));
            assertThat(otherSummaries)
                    .filteredOn(summary -> summary.queueName().equals("COMMUNITY_ESCALATION"))
                    .singleElement().satisfies(summary -> assertThat(summary.depth()).isEqualTo(1));
            var ownClaims = tx.execute(status -> service.claimedBy(actor));
            assertThat(ownClaims).extracting(CaseService.CaseSummary::caseId).containsExactly(safe);
            assertThat(jdbc.queryForObject("SELECT status FROM moderation_case WHERE id=?",
                    String.class, current)).isEqualTo("IN_REVIEW");
            assertThatThrownBy(() -> tx.execute(status -> service.read(actor, current)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.CASE_NOT_FOUND));
            // Another reviewer is unaffected, and the original owner can explicitly release a
            // previously held case without revealing or deciding its opted-out content.
            var otherClaim = tx.execute(status -> service.claimNext(other, "COMMUNITY_ESCALATION"));
            assertThat(otherClaim).isPresent().get()
                    .satisfies(receipt -> assertThat(receipt.detail().summary().caseId()).isEqualTo(excluded));
            tx.executeWithoutResult(status -> service.release(actor, current));
            assertThat(jdbc.queryForObject("SELECT status FROM moderation_case WHERE id=?",
                    String.class, current)).isEqualTo("OPEN");
        } finally {
            release.countDown();
            workers.shutdownNow();
            workers.awaitTermination(30, TimeUnit.SECONDS);
            for (UUID fixtureId : ids) {
                jdbc.update("DELETE FROM moderation_case WHERE id=?", fixtureId);
            }
            jdbc.update("DELETE FROM moderation_wellbeing_optout WHERE user_id=?", actor.userId());
        }
    }

    @Test
    void mixedSecondaryReasonIsExcludedBeforeEveryCaseProjectionAndConcurrentAppendCannotBeClaimed() throws Exception {
        var source = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(source);
        var preferences = new WellbeingOptOutStore(jdbc);
        var wellbeing = new WellbeingService(preferences, CLOCK);
        var actor = reviewer(true);
        var other = reviewer(true);
        List<UUID> ids = new ArrayList<>();
        var workers = Executors.newSingleThreadExecutor();
        CountDownLatch attached = new CountDownLatch(1);
        CountDownLatch commit = new CountDownLatch(1);
        var config = new Configuration().addAnnotatedClass(CaseEntity.class)
                .addAnnotatedClass(DecisionEntity.class).addAnnotatedClass(AppealEntity.class)
                .addAnnotatedClass(ReportEntity.class);
        config.getProperties().put("hibernate.connection.datasource", source);
        config.setProperty("hibernate.hbm2ddl.auto", "validate");

        try (EntityManagerFactory emf = config.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(source);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var cases = factory.getRepository(CaseRepository.class);
            var reports = factory.getRepository(ReportRepository.class);
            var decisions = factory.getRepository(DecisionRepository.class);
            var store = new ModerationQueryStore(jdbc);
            var service = new CaseService(cases, reports, decisions, mock(StrikeRepository.class),
                    preferences, mock(AccountDirectory.class), store, mock(AuditRecorder.class), CLOCK);
            tx.executeWithoutResult(status -> wellbeing.optOut(actor, Category.GRAPHIC_VIOLENCE));

            UUID mixed = fixture(jdbc, ids, "SPAM", 100);
            UUID held = fixture(jdbc, ids, "SPAM", 100);
            UUID safe = fixture(jdbc, ids, "SPAM", 99);
            UUID mixedTarget = UUID.randomUUID();
            UUID heldTarget = UUID.randomUUID();
            jdbc.update("UPDATE moderation_case SET target_type='POST', target_id=? WHERE id=?", mixedTarget, mixed);
            jdbc.update("UPDATE moderation_case SET target_type='POST', target_id=? WHERE id=?", heldTarget, held);
            tx.executeWithoutResult(status -> {
                cases.findByIdForUpdate(held).orElseThrow().claim(actor.userId(), NOW);
                attachSecondary(cases, reports, mixed, mixedTarget, true);
                attachSecondary(cases, reports, held, heldTarget, false);
                // A safe report sibling and an older decision must also not reopen a link to the mixed case.
                reports.save(new ReportEntity(UUID.randomUUID(), mixed, UUID.randomUUID(), ReportReason.SPAM,
                        "POST", mixedTarget, null, "Synthetic safe sibling", false, null, NOW));
                decisions.save(new DecisionEntity(UUID.randomUUID(), mixed, other.userId(),
                        DecisionEntity.Action.NO_ACTION, 1, "spam.synthetic", "Synthetic prior decision",
                        null, 0, null, null, NOW));
            });

            assertThat(tx.execute(status -> service.read(other, mixed)).reports())
                    .extracting(CaseService.ReportedDetail::reason).containsExactlyInAnyOrder("SPAM", "GRAPHIC_VIOLENCE");
            assertThatThrownBy(() -> tx.execute(status -> service.read(actor, mixed)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.CASE_NOT_FOUND));
            assertThatThrownBy(() -> tx.execute(status -> service.read(actor, held)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.CASE_NOT_FOUND));
            var mine = tx.execute(status -> service.claimedBy(actor));
            assertThat(mine).isEmpty();
            var actorDepths = tx.execute(status -> service.queueSummaries(actor));
            var otherDepths = tx.execute(status -> service.queueSummaries(other));
            assertThat(actorDepths).filteredOn(q -> q.queueName().equals("COMMUNITY_ESCALATION"))
                    .singleElement().satisfies(q -> assertThat(q.depth()).isEqualTo(1));
            assertThat(otherDepths).filteredOn(q -> q.queueName().equals("COMMUNITY_ESCALATION"))
                    .singleElement().satisfies(q -> assertThat(q.depth()).isEqualTo(2));

            Set<String> denied = Set.of("__NONE__");
            Set<String> excluded = Set.of("__NONE__", "GRAPHIC_VIOLENCE");
            var filter = ModerationQueryStore.CaseFilter.forTarget("POST", mixedTarget, null);
            assertThat(store.cases(denied, excluded, filter, null, null, 10)).isEmpty();
            assertThat(store.cases(denied, denied, filter, null, null, 10))
                    .extracting(ModerationQueryStore.Keyed::id).containsExactly(mixed);
            assertThat(store.queuePage("COMMUNITY_ESCALATION", actor.userId(), excluded, null, 0, 20))
                    .containsExactly(safe);
            assertThat(store.queueCases("COMMUNITY_ESCALATION", actor.userId(), excluded, null, null, 20))
                    .extracting(ModerationQueryStore.QueueKeyed::id).containsExactly(safe);
            var safeReport = new ModerationQueryStore.ReportFilter(null, null, "SPAM", "POST");
            assertThat(store.reports(denied, excluded, safeReport, null, null, 50))
                    .noneMatch(row -> row.caseId().equals(mixed));
            assertThat(store.reports(denied, denied, safeReport, null, null, 50))
                    .anyMatch(row -> row.caseId().equals(mixed));
            var decisionFilter = new ModerationQueryStore.DecisionFilter(mixed, null, null, null, null, null);
            assertThat(store.decisions(denied, excluded, decisionFilter, null, null, 10)).isEmpty();
            assertThat(store.decisions(denied, denied, decisionFilter, null, null, 10)).hasSize(1);
            var peek = tx.execute(status -> service.peek(actor, "COMMUNITY_ESCALATION", 20));
            assertThat(peek).extracting(CaseService.CaseSummary::caseId).containsExactly(safe);
            var firstClaim = tx.execute(status -> service.claimNext(actor, "COMMUNITY_ESCALATION"));
            assertThat(firstClaim).isPresent().get().satisfies(receipt -> assertThat(receipt.detail().summary().caseId()).isEqualTo(safe));
            assertThat(jdbc.queryForObject("SELECT status FROM moderation_case WHERE id=?", String.class, held))
                    .isEqualTo("IN_REVIEW");
            tx.executeWithoutResult(status -> service.release(actor, held));
            assertThat(jdbc.queryForObject("SELECT status FROM moderation_case WHERE id=?", String.class, held))
                    .isEqualTo("OPEN");

            UUID race = fixture(jdbc, ids, "SPAM", 100);
            UUID fallback = fixture(jdbc, ids, "SPAM", 99);
            UUID raceTarget = UUID.randomUUID();
            jdbc.update("UPDATE moderation_case SET target_type='POST', target_id=? WHERE id=?", raceTarget, race);
            var append = workers.submit(() -> tx.executeWithoutResult(status -> {
                attachSecondary(cases, reports, race, raceTarget, false);
                reports.flush();
                attached.countDown();
                try {
                    if (!commit.await(30, TimeUnit.SECONDS)) throw new AssertionError("Append not released");
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    throw new AssertionError(ex);
                }
            }));
            assertThat(attached.await(30, TimeUnit.SECONDS)).isTrue();
            try {
                // The actual intake lock is held. SKIP LOCKED must not assign the mixed row even
                // before its added reason is visible to another transaction.
                var claim = tx.execute(status -> service.claimNext(actor, "COMMUNITY_ESCALATION"));
                assertThat(claim).isPresent().get()
                        .satisfies(receipt -> assertThat(receipt.detail().summary().caseId()).isEqualTo(fallback));
            } finally {
                commit.countDown();
            }
            append.get(30, TimeUnit.SECONDS);
            var after = tx.execute(status -> service.peek(actor, "COMMUNITY_ESCALATION", 20));
            var otherAfter = tx.execute(status -> service.peek(other, "COMMUNITY_ESCALATION", 20));
            assertThat(after).isEmpty();
            assertThat(otherAfter).extracting(CaseService.CaseSummary::caseId).contains(race, mixed, held);
            assertThat(jdbc.queryForObject("SELECT assignee_id IS NULL FROM moderation_case WHERE id=?",
                    Boolean.class, race)).isTrue();
        } finally {
            commit.countDown();
            workers.shutdownNow();
            workers.awaitTermination(30, TimeUnit.SECONDS);
            for (UUID fixtureId : ids) jdbc.update("DELETE FROM moderation_case WHERE id=?", fixtureId);
            jdbc.update("DELETE FROM moderation_wellbeing_optout WHERE user_id=?", actor.userId());
        }
    }

    @Test
    void contentFactsUseWholeCaseExclusionsWithoutHidingOtherSafeCasesForTheSameTarget() {
        var jdbc = new JdbcTemplate(ThrowawayPostgres.dataSource());
        var ids = new ArrayList<UUID>();
        var facts = new ContentBrowseStore(jdbc);
        var browse = new ModerationQueryStore(jdbc);
        Set<String> none = Set.of("__NONE__");
        Set<String> opted = Set.of("__NONE__", "GRAPHIC_VIOLENCE");
        UUID safe = UUID.randomUUID(), liveMixed = UUID.randomUUID(), withdrawnMixed = UUID.randomUUID();
        try {
            UUID safeCase = fixture(jdbc, ids, "SPAM", 20);
            UUID liveCase = fixture(jdbc, ids, "SPAM", 20);
            UUID withdrawnCase = fixture(jdbc, ids, "SPAM", 20);
            UUID olderSafeCase = fixture(jdbc, ids, "SPAM", 20);
            jdbc.update("UPDATE moderation_case SET target_type='POST', target_id=? WHERE id=?", safe, safeCase);
            jdbc.update("UPDATE moderation_case SET target_type='POST', target_id=? WHERE id=?", liveMixed, liveCase);
            jdbc.update("UPDATE moderation_case SET target_type='POST', target_id=? WHERE id=?", withdrawnMixed,
                    withdrawnCase);
            jdbc.update("UPDATE moderation_case SET target_type='POST', target_id=?, status='CLOSED' WHERE id=?",
                    withdrawnMixed, olderSafeCase);

            contentReport(jdbc, safeCase, safe, "SPAM", false);
            contentReport(jdbc, safeCase, safe, "SPAM", true);
            contentReport(jdbc, liveCase, liveMixed, "SPAM", false);
            contentReport(jdbc, liveCase, liveMixed, "GRAPHIC_VIOLENCE", false);
            contentReport(jdbc, withdrawnCase, withdrawnMixed, "SPAM", false);
            contentReport(jdbc, withdrawnCase, withdrawnMixed, "GRAPHIC_VIOLENCE", true);
            contentReport(jdbc, olderSafeCase, withdrawnMixed, "SPAM", false);
            Set<UUID> targets = Set.of(safe, liveMixed, withdrawnMixed);

            assertThat(browse.cases(none, opted, ModerationQueryStore.CaseFilter.forTarget("POST", liveMixed, null),
                    null, null, 10)).isEmpty();
            assertThat(browse.cases(none, opted,
                    ModerationQueryStore.CaseFilter.forTarget("POST", withdrawnMixed, null), null, null, 10))
                    .extracting(ModerationQueryStore.Keyed::id).containsExactly(olderSafeCase);
            assertThat(facts.liveReportCounts(none, opted, "POST", targets))
                    .isEqualTo(java.util.Map.of(safe, 1, withdrawnMixed, 1));
            assertThat(facts.newestOpenCases(none, opted, "POST", targets))
                    .containsOnlyKeys(safe).extractingByKey(safe)
                    .satisfies(row -> assertThat(row.caseId()).isEqualTo(safeCase));

            // The same native facts for an unaffected reviewer are unchanged; withdrawn reports
            // never count as live, but their attached reason matters to the opt-out scope.
            assertThat(facts.liveReportCounts(none, none, "POST", targets))
                    .isEqualTo(java.util.Map.of(safe, 1, liveMixed, 2, withdrawnMixed, 2));
            assertThat(facts.newestOpenCases(none, none, "POST", targets))
                    .containsOnlyKeys(safe, liveMixed, withdrawnMixed);
            Set<String> denied = Set.of("COMMUNITY_ESCALATION");
            assertThat(facts.liveReportCounts(denied, none, "POST", targets)).isEmpty();
            assertThat(facts.newestOpenCases(denied, none, "POST", targets)).isEmpty();
        } finally {
            for (UUID fixtureId : ids) jdbc.update("DELETE FROM moderation_case WHERE id=?", fixtureId);
        }
    }

    private static void contentReport(JdbcTemplate jdbc, UUID caseId, UUID target, String reason, boolean withdrawn) {
        jdbc.update("""
                INSERT INTO moderation_report (id, case_id, reporter_id, reason, target_type, target_id,
                                               created_at, withdrawn_at)
                VALUES (?, ?, ?, ?, 'POST', ?, ?, ?)
                """, UUID.randomUUID(), caseId, UUID.randomUUID(), reason, target, Timestamp.from(NOW),
                withdrawn ? Timestamp.from(NOW) : null);
    }

    private static void attachSecondary(CaseRepository cases, ReportRepository reports,
                                        UUID caseId, UUID targetId, boolean withdrawn) {
        // Real report intake uses the canonical target advisory lock followed by the existing open case lock.
        cases.lockTargetCase("POST", targetId);
        var current = cases.findOpenForTarget("POST", targetId).orElseThrow();
        assertThat(current.getId()).isEqualTo(caseId);
        assertThat(current.getReason()).isEqualTo(ReportReason.SPAM);
        var report = new ReportEntity(UUID.randomUUID(), caseId, UUID.randomUUID(), ReportReason.GRAPHIC_VIOLENCE,
                "POST", targetId, null, "Synthetic opted-out secondary report", false, null, NOW);
        if (withdrawn) report.withdraw(NOW);
        reports.save(report);
    }

    private static void awaitAdvisoryWait(JdbcTemplate jdbc, java.util.concurrent.atomic.AtomicInteger pid)
            throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        while (System.nanoTime() < deadline) {
            if (pid.get() != 0 && Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT EXISTS(SELECT 1 FROM pg_locks
                        WHERE pid=? AND locktype='advisory' AND NOT granted)
                    """, Boolean.class, pid.get()))) return;
            Thread.sleep(25);
        }
        throw new AssertionError("Same-reviewer claim never waited on preference transaction lock");
    }

    private static UUID fixture(JdbcTemplate jdbc, List<UUID> ids, String reason, int priority) {
        UUID id = UUID.randomUUID();
        ids.add(id);
        jdbc.update("""
                INSERT INTO moderation_case (id, reason, severity, queue_name, status, subject_user_id,
                                             priority_score, sla_deadline, created_at)
                VALUES (?, ?, 3, 'COMMUNITY_ESCALATION', 'OPEN', ?, ?, ?, ?)
                """, id, reason, UUID.randomUUID(), priority, Timestamp.from(NOW.plusSeconds(3600)),
                Timestamp.from(NOW));
        return id;
    }

    private static NexoraPrincipal reviewer(boolean allowed) {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(Role.MODERATOR),
                allowed ? Set.of(Permission.MODERATION_WELLBEING_OPTOUT_OWN) : Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }
}
