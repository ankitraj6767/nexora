package com.nexora.moderation.infrastructure;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.messaging.api.MessageAccess;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.domain.AccountStandingService;
import com.nexora.moderation.domain.AppealEntity;
import com.nexora.moderation.domain.CaseEntity;
import com.nexora.moderation.domain.CaseService;
import com.nexora.moderation.domain.DecisionEntity;
import com.nexora.moderation.domain.PolicyCatalogue;
import com.nexora.moderation.domain.ReportEntity;
import com.nexora.moderation.domain.ReportService;
import com.nexora.moderation.domain.ReportableTargetResolver;
import com.nexora.moderation.domain.StaffCaseService;
import com.nexora.moderation.domain.StaffTargetResolver;
import com.nexora.moderation.domain.TriageScorer;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.RiskScores;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Real service transactions using JPA and PostgreSQL, with only domain-port fixtures mocked. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class TargetCaseCreationRaceDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final UUID POST_OWNER = UUID.randomUUID();
    private static final NexoraPrincipal FIRST = principal(UUID.randomUUID());
    private static final NexoraPrincipal SECOND = principal(UUID.randomUUID());

    @Test
    void firstReportsAndStaffCasesConvergeWithoutDuplicateCaseOrDuplicateReport() throws Exception {
        var source = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(source);
        var config = new Configuration().addAnnotatedClass(CaseEntity.class)
                .addAnnotatedClass(DecisionEntity.class).addAnnotatedClass(AppealEntity.class)
                .addAnnotatedClass(ReportEntity.class);
        config.getProperties().put("hibernate.connection.datasource", source);
        config.setProperty("hibernate.hbm2ddl.auto", "validate");
        var targetIds = new ArrayList<UUID>();
        var workers = Executors.newFixedThreadPool(3);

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
            var reports = factory.getRepository(ReportRepository.class);
            var labels = mock(SafetyLabelRepository.class);
            var policies = mock(PolicyCatalogue.class);
            when(policies.inForce()).thenReturn(policy());
            var targets = mock(ReportableTargetResolver.class);
            when(targets.resolveForReporter(any(), anyString(), any(UUID.class))).thenAnswer(invocation -> {
                String type = canonical(invocation.getArgument(1));
                UUID target = invocation.getArgument(2);
                return Optional.of(new ReportableTargetResolver.Target(type, target,
                        "PROFILE".equals(type) ? target : POST_OWNER, false, 0L, false));
            });
            var staffTargets = mock(StaffTargetResolver.class);
            when(staffTargets.resolve(anyString(), any(UUID.class))).thenAnswer(invocation -> {
                String type = invocation.getArgument(0);
                UUID target = invocation.getArgument(1);
                return Optional.of(new StaffTargetResolver.Resolved(type, target,
                        "PROFILE".equals(type) ? target : POST_OWNER, new Object(), List.of()));
            });
            var optOuts = mock(CaseService.WellbeingOptOutRepositoryPort.class);
            when(optOuts.activeCategoriesFor(any(), any())).thenReturn(Set.of());
            var accounts = mock(AccountDirectory.class);
            var standing = mock(AccountStandingService.class);
            var scorer = mock(TriageScorer.class);
            var store = new ModerationQueryStore(jdbc);
            var audit = mock(AuditRecorder.class);
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            var caseService = new CaseService(cases, reports, decisions, mock(StrikeRepository.class), optOuts,
                    accounts, store, audit, clock);
            var reportService = new ReportService(reports, cases, labels, policies, scorer, targets,
                    mock(MessageAccess.class), mock(RateLimiter.class), clock, standing,
                    new StaticListableBeanFactory().getBeanProvider(RiskScores.class), accounts,
                    mock(DomainEventPublisher.class));
            var staffService = new StaffCaseService(cases, caseService, staffTargets, policies, scorer,
                    standing, accounts, labels, store, audit, clock);

            // Two independent reports on an initially absent target wait on the target key, not a missing row.
            UUID sameTarget = target(targetIds), unrelatedTarget = target(targetIds);
            Gate reportsGate = new Gate();
            var firstReport = workers.submit(() -> tx.execute(status -> {
                var receipt = reportService.file(FIRST, report("POST", sameTarget));
                reportsGate.pause();
                return receipt;
            }));
            try {
                reportsGate.awaitEntered();
                var competingReport = workers.submit(() -> tx.execute(status ->
                        reportService.file(SECOND, report("post", sameTarget))));
                assertWaiting(competingReport);
                // Different target must proceed while the first target remains locked.
                var separate = workers.submit(() -> tx.execute(status ->
                        reportService.file(FIRST, report("POST", unrelatedTarget)))).get(10, TimeUnit.SECONDS);
                assertThat(separate).isNotNull();
                reportsGate.release.countDown();
                var left = firstReport.get(30, TimeUnit.SECONDS);
                var right = competingReport.get(30, TimeUnit.SECONDS);
                assertThat(right.caseId()).isEqualTo(left.caseId());
                assertThat(right.reportId()).isNotEqualTo(left.reportId());
                assertThat(separate.caseId()).isNotEqualTo(left.caseId());
                assertTarget(jdbc, "POST", sameTarget, 2, 0, left.caseId());
                assertTarget(jdbc, "POST", unrelatedTarget, 1, 0, separate.caseId());
            } finally {
                reportsGate.release.countDown();
            }

            // A simultaneous same-reporter retry returns the documented conflict, never a duplicate or 500.
            UUID retryTarget = target(targetIds);
            Gate retryGate = new Gate();
            var original = workers.submit(() -> tx.execute(status -> {
                var receipt = reportService.file(FIRST, report("POST", retryTarget));
                retryGate.pause();
                return receipt;
            }));
            try {
                retryGate.awaitEntered();
                var retry = workers.submit(() -> {
                    try {
                        tx.execute(status -> reportService.file(FIRST, report("POST", retryTarget)));
                        return null;
                    } catch (NexoraException error) {
                        return error.code();
                    }
                });
                assertWaiting(retry);
                retryGate.release.countDown();
                var accepted = original.get(30, TimeUnit.SECONDS);
                assertThat(retry.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.ALREADY_REPORTED);
                assertTarget(jdbc, "POST", retryTarget, 1, 0, accepted.caseId());
            } finally {
                retryGate.release.countDown();
            }

            // Staff-first and user-first must use the same canonical PROFILE target key, despite USER alias.
            UUID profile = target(targetIds);
            Gate staffGate = new Gate();
            var opened = workers.submit(() -> tx.execute(status -> {
                var receipt = staffService.open(FIRST, staff("user", profile));
                staffGate.pause();
                return receipt;
            }));
            try {
                staffGate.awaitEntered();
                var filed = workers.submit(() -> tx.execute(status ->
                        reportService.file(SECOND, report("PROFILE", profile))));
                assertWaiting(filed);
                staffGate.release.countDown();
                var staffReceipt = opened.get(30, TimeUnit.SECONDS);
                var userReceipt = filed.get(30, TimeUnit.SECONDS);
                assertThat(staffReceipt.created()).isTrue();
                assertThat(userReceipt.caseId()).isEqualTo(staffReceipt.caseId());
                assertTarget(jdbc, "PROFILE", profile, 1, 1, staffReceipt.caseId());
            } finally {
                staffGate.release.countDown();
            }

            UUID otherProfile = target(targetIds);
            Gate userGate = new Gate();
            var filedFirst = workers.submit(() -> tx.execute(status -> {
                var receipt = reportService.file(FIRST, report("USER", otherProfile));
                userGate.pause();
                return receipt;
            }));
            try {
                userGate.awaitEntered();
                var staffSecond = workers.submit(() -> tx.execute(status ->
                        staffService.open(SECOND, staff("profile", otherProfile))));
                assertWaiting(staffSecond);
                userGate.release.countDown();
                var userReceipt = filedFirst.get(30, TimeUnit.SECONDS);
                var staffReceipt = staffSecond.get(30, TimeUnit.SECONDS);
                assertThat(staffReceipt.created()).isFalse();
                assertThat(staffReceipt.caseId()).isEqualTo(userReceipt.caseId());
                assertTarget(jdbc, "PROFILE", otherProfile, 1, 1, userReceipt.caseId());
            } finally {
                userGate.release.countDown();
            }

            // Rollback does not leave a process-local lock, phantom receipt or partial report/case.
            UUID rollbackTarget = target(targetIds);
            Gate rollbackGate = new Gate();
            var aborted = workers.submit(() -> tx.execute(status -> {
                reportService.file(FIRST, report("POST", rollbackTarget));
                rollbackGate.pause();
                throw new IllegalStateException("Synthetic rollback");
            }));
            try {
                rollbackGate.awaitEntered();
                var retried = workers.submit(() -> tx.execute(status ->
                        reportService.file(FIRST, report("POST", rollbackTarget))));
                assertWaiting(retried);
                rollbackGate.release.countDown();
                assertThatThrownBy(() -> aborted.get(30, TimeUnit.SECONDS)).isInstanceOf(ExecutionException.class);
                var accepted = retried.get(30, TimeUnit.SECONDS);
                assertTarget(jdbc, "POST", rollbackTarget, 1, 0, accepted.caseId());
            } finally {
                rollbackGate.release.countDown();
            }
        } finally {
            workers.shutdownNow();
            workers.awaitTermination(30, TimeUnit.SECONDS);
            for (UUID targetId : targetIds) jdbc.update("DELETE FROM moderation_case WHERE target_id = ?", targetId);
        }
    }

    private static UUID target(List<UUID> ids) {
        UUID id = UUID.randomUUID();
        ids.add(id);
        return id;
    }

    private static void assertTarget(JdbcTemplate jdbc, String type, UUID targetId, int reports, int notes, UUID caseId) {
        assertThat(jdbc.queryForList("SELECT id FROM moderation_case WHERE target_type = ? AND target_id = ?",
                UUID.class, type, targetId)).containsExactly(caseId);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM moderation_report WHERE case_id = ?", Long.class, caseId))
                .isEqualTo((long) reports);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM moderation_case_note WHERE case_id = ?", Long.class, caseId))
                .isEqualTo((long) notes);
    }

    private static String canonical(String raw) {
        String type = raw.strip().toUpperCase(Locale.ROOT);
        return "USER".equals(type) ? "PROFILE" : type;
    }

    private static ReportService.Command report(String type, UUID target) {
        return new ReportService.Command("SPAM", type, target, "Synthetic report", false, null);
    }

    private static StaffCaseService.Command staff(String type, UUID target) {
        return new StaffCaseService.Command(type, target, "SPAM", "Synthetic staff routing", null);
    }

    private static PolicyCatalogue.Policy policy() {
        var reasons = new EnumMap<ReportReason, PolicyCatalogue.ReasonPolicy>(ReportReason.class);
        for (ReportReason reason : ReportReason.values()) {
            reasons.put(reason, new PolicyCatalogue.ReasonPolicy(reason, 2, Duration.ofHours(4), null, null));
        }
        return new PolicyCatalogue.Policy(1, Instant.EPOCH, null, reasons, Map.of("severityNorm", 40));
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(Role.MODERATOR),
                Set.of(Permission.MODERATION_CASE_CREATE, Permission.MODERATION_CASE_READ),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }

    private static void assertWaiting(Future<?> future) {
        assertThatThrownBy(() -> future.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
    }

    private static final class Gate {
        private final CountDownLatch entered = new CountDownLatch(1);
        private final CountDownLatch release = new CountDownLatch(1);

        void awaitEntered() throws InterruptedException {
            assertThat(entered.await(30, TimeUnit.SECONDS)).isTrue();
        }

        void pause() {
            entered.countDown();
            try {
                if (!release.await(30, TimeUnit.SECONDS)) throw new AssertionError("Transaction was not released");
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new AssertionError(error);
            }
        }
    }
}
