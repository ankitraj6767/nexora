package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.AppealEntity;
import com.nexora.moderation.domain.AppealService;
import com.nexora.moderation.domain.CaseEntity;
import com.nexora.moderation.domain.DecisionEntity;
import com.nexora.moderation.domain.DecisionService;
import com.nexora.moderation.domain.EnforcementService;
import com.nexora.moderation.domain.ReportEntity;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.DisplayName;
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
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

/** Real JPA queries and transaction locks, against a disposable migrated PostgreSQL only. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("appeal lifecycle (PostgreSQL)")
class AppealLifecycleDbTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final String POLICY = "spam.unsolicited-bulk-content";

    @Test
    @DisplayName("minimal projection agrees with stored evidence and assignment cannot race a committed decision")
    void contextAndTerminalRace() throws Exception {
        var dataSource = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(dataSource);
        var configuration = new Configuration()
                .addAnnotatedClass(AppealEntity.class)
                .addAnnotatedClass(DecisionEntity.class)
                .addAnnotatedClass(CaseEntity.class)
                .addAnnotatedClass(ReportEntity.class);
        configuration.getProperties().put("hibernate.connection.datasource", dataSource);
        configuration.setProperty("hibernate.hbm2ddl.auto", "validate");

        UUID caseId = UUID.randomUUID();
        UUID appellant = UUID.randomUUID();
        UUID originalDecider = UUID.randomUUID();
        UUID decisionId = UUID.randomUUID();
        UUID appealId = UUID.randomUUID();
        NexoraPrincipal reviewer = senior(UUID.randomUUID());
        NexoraPrincipal otherReviewer = senior(UUID.randomUUID());

        jdbc.update("""
                INSERT INTO moderation_case (id, reason, severity, queue_name, status, subject_user_id,
                                             sla_deadline, created_at)
                VALUES (?, 'SPAM', 2, 'SEV_STANDARD', 'DECIDED', ?, ?, ?)
                """, caseId, appellant, Timestamp.from(NOW.plus(Duration.ofDays(7))), Timestamp.from(NOW));

        try (EntityManagerFactory emf = configuration.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(dataSource);
            manager.afterPropertiesSet();
            var transactions = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var appeals = factory.getRepository(AppealRepository.class);
            var decisions = factory.getRepository(DecisionRepository.class);
            var enforcement = mock(EnforcementService.class);
            var audit = mock(DecisionService.ModerationAuditPort.class);
            var service = new AppealService(appeals, decisions, mock(CaseRepository.class), enforcement,
                    audit, Clock.fixed(NOW, ZoneOffset.UTC));

            transactions.executeWithoutResult(status -> {
                em.persist(new DecisionEntity(decisionId, caseId, originalDecider,
                        DecisionEntity.Action.WARNING, 1, POLICY, "Private synthetic rationale", null, 1,
                        appellant, null, NOW));
                em.persist(new AppealEntity(appealId, decisionId, appellant, "Synthetic statement", "OTHER",
                        NOW, NOW.plus(Duration.ofDays(7))));
            });

            var rows = transactions.execute(status -> decisions.findAppealReviewRows(java.util.List.of(decisionId)));
            assertThat(rows).hasSize(1);
            var context = rows.getFirst();
            assertThat(context.getCaseId()).isEqualTo(caseId);
            assertThat(context.getAction()).isEqualTo("WARNING");
            assertThat(context.getPolicyRule()).isEqualTo(POLICY);
            assertThat(context.getSubjectUserId()).isEqualTo(appellant);
            assertThat(context.getDecidedBy()).isEqualTo(originalDecider);

            // The first transaction has recorded an overturn but keeps its row lock until audit returns.
            // The second transaction must wait, then reread the terminal state rather than reopening it.
            CountDownLatch decisionReachedAudit = new CountDownLatch(1);
            CountDownLatch releaseDecision = new CountDownLatch(1);
            CountDownLatch assignmentStarted = new CountDownLatch(1);
            doAnswer(invocation -> {
                decisionReachedAudit.countDown();
                if (!releaseDecision.await(30, TimeUnit.SECONDS)) {
                    throw new AssertionError("Test did not release the decision transaction");
                }
                return null;
            }).when(audit).recordAppealOutcome(any(), any(), any());

            var executor = Executors.newFixedThreadPool(2);
            try {
                var decided = executor.submit(() -> transactions.execute(status ->
                        service.decide(reviewer, appealId, "OVERTURNED", "Verified correction.")));
                assertThat(decisionReachedAudit.await(30, TimeUnit.SECONDS)).isTrue();
                var racedAssignment = executor.submit(() -> {
                    assignmentStarted.countDown();
                    try {
                        transactions.executeWithoutResult(status -> service.assign(otherReviewer, appealId));
                        return null;
                    } catch (NexoraException error) {
                        return error.code();
                    }
                });
                assertThat(assignmentStarted.await(5, TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> racedAssignment.get(250, TimeUnit.MILLISECONDS))
                        .isInstanceOf(TimeoutException.class);
                releaseDecision.countDown();

                assertThat(decided.get(30, TimeUnit.SECONDS))
                        .isEqualTo(new AppealService.Decided(appealId, "OVERTURNED", true));
                assertThat(racedAssignment.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.CONFLICT);
            } finally {
                releaseDecision.countDown();
                executor.shutdownNow();
                executor.awaitTermination(30, TimeUnit.SECONDS);
            }

            assertThat(jdbc.queryForObject("SELECT status FROM moderation_appeal WHERE id = ?",
                    String.class, appealId)).isEqualTo("DECIDED");
            assertThat(jdbc.queryForObject("SELECT outcome_note FROM moderation_appeal WHERE id = ?",
                    String.class, appealId)).isEqualTo("Verified correction.");
            assertThat(jdbc.queryForObject("SELECT reversed_at IS NOT NULL FROM moderation_decision WHERE id = ?",
                    Boolean.class, decisionId)).isTrue();
            verify(audit, times(1)).recordAppealOutcome(any(), any(), any());
            verify(enforcement, times(1)).reverse(any(), any(), any());
        } finally {
            jdbc.update("DELETE FROM moderation_case WHERE id = ?", caseId);
        }
    }

    @Test
    @DisplayName("concurrent assignments preserve the first reviewer, same-owner retry and independent decision")
    void assignmentDoesNotReplaceCurrentReviewer() throws Exception {
        var dataSource = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(dataSource);
        var configuration = new Configuration()
                .addAnnotatedClass(AppealEntity.class)
                .addAnnotatedClass(DecisionEntity.class)
                .addAnnotatedClass(CaseEntity.class)
                .addAnnotatedClass(ReportEntity.class);
        configuration.getProperties().put("hibernate.connection.datasource", dataSource);
        configuration.setProperty("hibernate.hbm2ddl.auto", "validate");

        UUID caseId = UUID.randomUUID();
        UUID appellant = UUID.randomUUID();
        UUID originalDecider = UUID.randomUUID();
        UUID decisionId = UUID.randomUUID();
        UUID appealId = UUID.randomUUID();
        NexoraPrincipal first = senior(UUID.randomUUID());
        NexoraPrincipal second = senior(UUID.randomUUID());
        jdbc.update("""
                INSERT INTO moderation_case (id, reason, severity, queue_name, status, subject_user_id,
                                             sla_deadline, created_at)
                VALUES (?, 'SPAM', 2, 'SEV_STANDARD', 'DECIDED', ?, ?, ?)
                """, caseId, appellant, Timestamp.from(NOW.plus(Duration.ofDays(7))), Timestamp.from(NOW));

        try (EntityManagerFactory emf = configuration.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(dataSource);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var appeals = factory.getRepository(AppealRepository.class);
            var decisions = factory.getRepository(DecisionRepository.class);
            var enforcement = mock(EnforcementService.class);
            var audit = mock(DecisionService.ModerationAuditPort.class);
            var service = new AppealService(appeals, decisions, mock(CaseRepository.class), enforcement,
                    audit, Clock.fixed(NOW, ZoneOffset.UTC));
            tx.executeWithoutResult(status -> {
                em.persist(new DecisionEntity(decisionId, caseId, originalDecider,
                        DecisionEntity.Action.WARNING, 1, POLICY, "Private synthetic rationale", null, 1,
                        appellant, null, NOW));
                em.persist(new AppealEntity(appealId, decisionId, appellant, "Synthetic statement", "OTHER",
                        NOW, NOW.plus(Duration.ofDays(7))));
            });

            CountDownLatch firstAssigned = new CountDownLatch(1);
            CountDownLatch releaseFirst = new CountDownLatch(1);
            CountDownLatch secondStarted = new CountDownLatch(1);
            AtomicInteger secondPid = new AtomicInteger();
            var executor = Executors.newFixedThreadPool(2);
            try {
                var winning = executor.submit(() -> tx.executeWithoutResult(status -> {
                    service.assign(first, appealId);
                    em.flush();
                    firstAssigned.countDown();
                    try {
                        if (!releaseFirst.await(30, TimeUnit.SECONDS)) {
                            throw new AssertionError("Test did not release the assignment transaction");
                        }
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        throw new AssertionError(interrupted);
                    }
                }));
                assertThat(firstAssigned.await(30, TimeUnit.SECONDS)).isTrue();
                var racing = executor.submit(() -> {
                    try {
                        tx.executeWithoutResult(status -> {
                            secondPid.set(java.util.Objects.requireNonNull(jdbc.queryForObject(
                                    "SELECT pg_backend_pid()", Integer.class)));
                            secondStarted.countDown();
                            service.assign(second, appealId);
                        });
                        return null;
                    } catch (NexoraException error) {
                        return error.code();
                    }
                });
                assertThat(secondStarted.await(5, TimeUnit.SECONDS)).isTrue();
                awaitBlockingPid(jdbc, secondPid.get());
                releaseFirst.countDown();
                winning.get(30, TimeUnit.SECONDS);
                assertThat(racing.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.CONFLICT);
            } finally {
                releaseFirst.countDown();
                executor.shutdownNow();
                executor.awaitTermination(30, TimeUnit.SECONDS);
            }

            assertThat(jdbc.queryForObject("SELECT status FROM moderation_appeal WHERE id = ?",
                    String.class, appealId)).isEqualTo("IN_REVIEW");
            assertThat(jdbc.queryForObject("SELECT assignee_id FROM moderation_appeal WHERE id = ?",
                    UUID.class, appealId)).isEqualTo(first.userId());
            String assignedVersion = jdbc.queryForObject("SELECT xmin::text FROM moderation_appeal WHERE id = ?",
                    String.class, appealId);
            tx.executeWithoutResult(status -> service.assign(first, appealId));
            assertThat(jdbc.queryForObject("SELECT xmin::text FROM moderation_appeal WHERE id = ?",
                    String.class, appealId)).isEqualTo(assignedVersion);
            // Assignment does not change the documented independent decision authority.
            AppealService.Decided result = tx.execute(status -> service.decide(second, appealId, "UPHELD", "Synthetic answer."));
            assertThat(result).isEqualTo(new AppealService.Decided(appealId, "UPHELD", false));
            assertThat(jdbc.queryForObject("SELECT status FROM moderation_appeal WHERE id = ?",
                    String.class, appealId)).isEqualTo("DECIDED");
            assertThat(jdbc.queryForObject("SELECT assignee_id FROM moderation_appeal WHERE id = ?",
                    UUID.class, appealId)).isEqualTo(first.userId());
            assertThat(jdbc.queryForObject("SELECT decided_by FROM moderation_appeal WHERE id = ?",
                    UUID.class, appealId)).isEqualTo(second.userId());
            verify(audit, times(1)).recordAppealOutcome(any(), any(), any());
        } finally {
            jdbc.update("DELETE FROM moderation_case WHERE id = ?", caseId);
        }
    }

    private static void awaitBlockingPid(JdbcTemplate jdbc, int pid) throws InterruptedException {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < until) {
            jdbc.execute("SELECT pg_stat_clear_snapshot()");
            Boolean waiting = jdbc.queryForObject("""
                    SELECT EXISTS(SELECT 1 FROM pg_stat_activity
                        WHERE pid = ? AND wait_event_type = 'Lock'
                          AND cardinality(pg_blocking_pids(pid)) > 0)
                    """, Boolean.class, pid);
            if (Boolean.TRUE.equals(waiting)) return;
            Thread.sleep(20);
        }
        throw new AssertionError("Second assignment never waited on the appeal row");
    }

    private static NexoraPrincipal senior(UUID userId) {
        return new NexoraPrincipal(userId, UUID.randomUUID(), Set.of(Role.SENIOR_MODERATOR),
                Set.of(Permission.APPEALS_APPEAL_READ_ANY, Permission.APPEALS_APPEAL_ASSIGN,
                        Permission.APPEALS_APPEAL_DECIDE, Permission.APPEALS_APPEAL_DECIDE_SEVERE),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }
}
