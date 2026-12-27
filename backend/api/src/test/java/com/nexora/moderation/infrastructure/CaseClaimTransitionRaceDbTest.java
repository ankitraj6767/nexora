package com.nexora.moderation.infrastructure;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.domain.AppealEntity;
import com.nexora.moderation.domain.CaseEntity;
import com.nexora.moderation.domain.CaseService;
import com.nexora.moderation.domain.DecisionEntity;
import com.nexora.moderation.domain.DecisionService;
import com.nexora.moderation.domain.EnforcementService;
import com.nexora.moderation.domain.ReportEntity;
import com.nexora.moderation.domain.ModerationMaintenanceWorker;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.testing.ThrowawayPostgres;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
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
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Real case row locks and SKIP LOCKED on a disposable migrated PostgreSQL. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CaseClaimTransitionRaceDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final NexoraPrincipal FIRST = reviewer(UUID.randomUUID());
    private static final NexoraPrincipal SECOND = reviewer(UUID.randomUUID());

    @Test
    void caseOwnerAndStatusAreSerializedAcrossClaimsDecisionsReleaseEscalationAndReaper() throws Exception {
        var source = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(source);
        var config = new Configuration().addAnnotatedClass(CaseEntity.class)
                .addAnnotatedClass(DecisionEntity.class).addAnnotatedClass(AppealEntity.class)
                .addAnnotatedClass(ReportEntity.class);
        config.getProperties().put("hibernate.connection.datasource", source);
        config.setProperty("hibernate.hbm2ddl.auto", "validate");
        var caseIds = new ArrayList<UUID>();
        var workers = Executors.newFixedThreadPool(4);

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
            var enforcement = mock(EnforcementService.class);
            var decisionAudit = mock(DecisionService.ModerationAuditPort.class);
            var audit = mock(AuditRecorder.class);
            var store = mock(ModerationQueryStore.class);
            var strikes = mock(StrikeRepository.class);
            var optOuts = mock(CaseService.WellbeingOptOutRepositoryPort.class);
            when(optOuts.activeCategoriesFor(any(), any())).thenReturn(Set.of());
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            var caseService = new CaseService(cases, mock(ReportRepository.class), decisions, strikes, optOuts,
                    mock(AccountDirectory.class), store, audit, clock);
            var decisionService = new DecisionService(cases, decisions, enforcement, decisionAudit, clock, () -> false, org.mockito.Mockito.mock(com.nexora.communities.api.CommunityAccess.class), org.mockito.Mockito.mock(com.nexora.identity.api.CurrentRoleAuthority.class), new WellbeingOptOutStore(jdbc));
            when(enforcement.apply(any(), any(), any())).thenReturn(
                    new EnforcementService.Applied(List.of(), List.of(), null, null));
            ObjectProvider<MeterRegistry> meters = new StaticListableBeanFactory().getBeanProvider(MeterRegistry.class);

            // The actual queue claim skips a locked candidate and never hands it to a competing reviewer.
            UUID decidedCase = fixture(jdbc, caseIds);
            Gate claimGate = new Gate();
            var claim = workers.submit(() -> tx.execute(status -> {
                var receipt = caseService.claimNext(FIRST, "SEV_STANDARD").orElseThrow();
                claimGate.pauseUnchecked();
                return receipt;
            }));
            try {
                claimGate.awaitEntered();
                assertThat(workers.submit(() -> tx.execute(status ->
                        caseService.claimNext(SECOND, "SEV_STANDARD"))).get(5, TimeUnit.SECONDS)).isEmpty();
            } finally {
                claimGate.release.countDown();
            }
            var receipt = claim.get(30, TimeUnit.SECONDS);
            assertThat(receipt.detail().summary().caseId()).isEqualTo(decidedCase);
            assertThat(receipt.detail().assignedToYou()).isTrue();
            assertThat(state(jdbc, decidedCase)).isEqualTo("IN_REVIEW");

            // A valid decision holds the row through the enforcement/audit transaction. Both stale owner
            // writes wait and then fail. The reaper's later cutoff skips the in-flight write instead.
            Gate decideGate = new Gate();
            doAnswer(invocation -> decideGate.pauseUnchecked()).when(decisionAudit).recordDecision(any(), any(), any());
            var decide = workers.submit(() -> tx.execute(status -> decisionService.decide(FIRST, decidedCase,
                    command(receipt.lockToken()))));
            try {
                decideGate.awaitEntered();
                var release = submitError(workers, () -> tx.executeWithoutResult(status ->
                        caseService.release(FIRST, decidedCase)));
                var escalate = submitError(workers, () -> tx.executeWithoutResult(status ->
                        caseService.escalate(FIRST, decidedCase, "Stale synthetic escalation")));
                assertWaiting(release);
                assertWaiting(escalate);
                var laterWorker = new ModerationMaintenanceWorker(cases, mock(RestrictionRepository.class), strikes,
                        mock(SafetyLabelRepository.class), manager,
                        Clock.fixed(NOW.plus(CaseEntity.LOCK_DURATION), ZoneOffset.UTC), meters,
                        mock(ReachLimitRepository.class));
                workers.submit(laterWorker::releaseStaleLocks).get(5, TimeUnit.SECONDS);
                assertThat(state(jdbc, decidedCase)).isEqualTo("IN_REVIEW");
                decideGate.release.countDown();
                assertThat(decide.get(30, TimeUnit.SECONDS)).isNotNull();
                assertThat(release.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.CASE_NOT_ASSIGNED);
                assertThat(escalate.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.CASE_NOT_ASSIGNED);
            } finally {
                decideGate.release.countDown();
            }
            assertThat(state(jdbc, decidedCase)).isEqualTo("DECIDED");
            assertThat(countDecisions(jdbc, decidedCase)).isEqualTo(1);
            verify(enforcement).apply(any(), any(), any());
            verify(store, never()).insertNote(any(), any(), any(), any(), any(), any(), any(), any());
            verify(audit, never()).record(any());

            // Release wins: a stale decision cannot apply after its owner released the row; a later claim
            // mints a different token, and the old owner cannot take the new reviewer's claim away.
            clearInvocations(enforcement);
            reset(decisionAudit);
            UUID releaseCase = fixture(jdbc, caseIds);
            UUID releaseToken = tx.execute(status -> cases.findByIdForUpdate(releaseCase).orElseThrow()
                    .claim(FIRST.userId(), NOW));
            Gate releaseGate = new Gate();
            var releasing = workers.submit(() -> tx.executeWithoutResult(status -> {
                caseService.release(FIRST, releaseCase);
                releaseGate.pauseUnchecked();
            }));
            try {
                releaseGate.awaitEntered();
                var staleDecision = submitError(workers, () -> tx.execute(status ->
                        decisionService.decide(FIRST, releaseCase, command(releaseToken))));
                assertWaiting(staleDecision);
                releaseGate.release.countDown();
                releasing.get(30, TimeUnit.SECONDS);
                assertThat(staleDecision.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.CASE_NOT_ASSIGNED);
            } finally {
                releaseGate.release.countDown();
            }
            assertThat(state(jdbc, releaseCase)).isEqualTo("OPEN");
            assertThat(countDecisions(jdbc, releaseCase)).isZero();
            UUID newToken = tx.execute(status -> cases.findByIdForUpdate(releaseCase).orElseThrow()
                    .claim(SECOND.userId(), NOW));
            assertThat(newToken).isNotEqualTo(releaseToken);
            assertThatThrownBy(() -> tx.executeWithoutResult(status -> caseService.release(FIRST, releaseCase)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.CASE_NOT_ASSIGNED));
            // Finish this fixture without leaving another candidate in the queue.
            tx.executeWithoutResult(status -> caseService.release(SECOND, releaseCase));
            jdbc.update("DELETE FROM moderation_case WHERE id = ?", releaseCase);

            // Escalation wins: the original queue/claim is atomically replaced and only one note is recorded;
            // a decision from the old claim cannot close or enforce the now-escalated case.
            UUID escalationCase = fixture(jdbc, caseIds);
            UUID escalationToken = tx.execute(status -> cases.findByIdForUpdate(escalationCase).orElseThrow()
                    .claim(FIRST.userId(), NOW));
            Gate escalateGate = new Gate();
            var escalating = workers.submit(() -> tx.executeWithoutResult(status -> {
                caseService.escalate(FIRST, escalationCase, "Synthetic routing note");
                escalateGate.pauseUnchecked();
            }));
            try {
                escalateGate.awaitEntered();
                var staleDecision = submitError(workers, () -> tx.execute(status ->
                        decisionService.decide(FIRST, escalationCase, command(escalationToken))));
                assertWaiting(staleDecision);
                escalateGate.release.countDown();
                escalating.get(30, TimeUnit.SECONDS);
                assertThat(staleDecision.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.CASE_NOT_ASSIGNED);
            } finally {
                escalateGate.release.countDown();
            }
            assertThat(state(jdbc, escalationCase)).isEqualTo("OPEN");
            assertThat(jdbc.queryForObject("SELECT queue_name FROM moderation_case WHERE id = ?",
                    String.class, escalationCase)).isEqualTo("SEV_HIGH");
            assertThat(countDecisions(jdbc, escalationCase)).isZero();
            verify(store).insertNote(any(), any(), any(), any(), any(), any(), any(), any());
            verify(audit).record(any());
            verify(enforcement, never()).apply(any(), any(), any());

            // The exact lease boundary is expired. A stale escalation cannot route it; the reaper may
            // release it, a new claim gets a new token, and the expired former owner cannot write it.
            UUID expiredCase = fixture(jdbc, caseIds);
            UUID expiredToken = tx.execute(status -> cases.findByIdForUpdate(expiredCase).orElseThrow()
                    .claim(FIRST.userId(), NOW.minus(CaseEntity.LOCK_DURATION)));
            assertThatThrownBy(() -> tx.executeWithoutResult(status -> caseService.escalate(FIRST, expiredCase, "")))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.CASE_LOCKED));
            new ModerationMaintenanceWorker(cases, mock(RestrictionRepository.class), strikes,
                    mock(SafetyLabelRepository.class), manager, clock, meters, mock(ReachLimitRepository.class))
                    .releaseStaleLocks();
            assertThat(state(jdbc, expiredCase)).isEqualTo("OPEN");
            UUID fresh = tx.execute(status -> cases.findByIdForUpdate(expiredCase).orElseThrow()
                    .claim(FIRST.userId(), NOW));
            assertThat(fresh).isNotEqualTo(expiredToken);
            assertThatThrownBy(() -> tx.execute(status ->
                    decisionService.decide(FIRST, expiredCase, command(expiredToken))))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.CASE_LOCKED));
            verify(enforcement, never()).apply(any(), any(), any());
        } finally {
            workers.shutdownNow();
            workers.awaitTermination(30, TimeUnit.SECONDS);
            for (UUID caseId : caseIds) {
                jdbc.update("DELETE FROM moderation_case WHERE id = ?", caseId);
            }
        }
    }

    private static UUID fixture(JdbcTemplate jdbc, List<UUID> caseIds) {
        UUID id = UUID.randomUUID();
        caseIds.add(id);
        jdbc.update("""
                INSERT INTO moderation_case (id, reason, severity, queue_name, status, subject_user_id,
                                             priority_score, sla_deadline, created_at)
                VALUES (?, 'SPAM', 2, 'SEV_STANDARD', 'OPEN', ?, 100, ?, ?)
                """, id, UUID.randomUUID(), Timestamp.from(NOW.plusSeconds(3600)), Timestamp.from(NOW));
        return id;
    }

    private static String state(JdbcTemplate jdbc, UUID id) {
        return jdbc.queryForObject("SELECT status FROM moderation_case WHERE id = ?", String.class, id);
    }

    private static long countDecisions(JdbcTemplate jdbc, UUID id) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM moderation_decision WHERE case_id = ?", Long.class, id);
    }

    private static DecisionService.Command command(UUID lock) {
        return new DecisionService.Command("WARNING", lock, "spam.unsolicited-bulk-content",
                "Synthetic reviewed evidence.", null, null, null);
    }

    private static Future<ErrorCode> submitError(java.util.concurrent.ExecutorService workers, Runnable action) {
        return workers.submit(() -> {
            try {
                action.run();
                return null;
            } catch (NexoraException error) {
                return error.code();
            }
        });
    }

    private static void assertWaiting(Future<?> future) {
        assertThatThrownBy(() -> future.get(250, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
    }

    private static final class Gate {
        private final CountDownLatch entered = new CountDownLatch(1);
        private final CountDownLatch release = new CountDownLatch(1);

        void awaitEntered() throws InterruptedException {
            assertThat(entered.await(30, TimeUnit.SECONDS)).isTrue();
        }

        Object pauseUnchecked() {
            entered.countDown();
            try {
                if (!release.await(30, TimeUnit.SECONDS)) throw new AssertionError("Transaction was not released");
                return null;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError(e);
            }
        }
    }

    private static NexoraPrincipal reviewer(UUID userId) {
        return new NexoraPrincipal(userId, UUID.randomUUID(), Set.of(Role.MODERATOR),
                Set.of(Permission.MODERATION_CONTENT_REMOVE), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T3, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("password", "totp"), null, null, "en", null);
    }
}
