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
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Real JPA row locks held across commit; enforcement is a spyable collaborator, not a live user account. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ConfirmationReversalRaceDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final NexoraPrincipal FIRST = senior(UUID.randomUUID());
    private static final NexoraPrincipal SECOND = senior(UUID.randomUUID());

    @Test
    void confirmationAndReversalShareOneSerializationPoint() throws Exception {
        var source = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(source);
        var config = new Configuration().addAnnotatedClass(CaseEntity.class)
                .addAnnotatedClass(DecisionEntity.class).addAnnotatedClass(AppealEntity.class)
                .addAnnotatedClass(ReportEntity.class);
        config.getProperties().put("hibernate.connection.datasource", source);
        config.setProperty("hibernate.hbm2ddl.auto", "validate");
        var caseIds = new ArrayList<UUID>();

        try (EntityManagerFactory emf = config.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(source);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var appeals = factory.getRepository(AppealRepository.class);
            var decisions = factory.getRepository(DecisionRepository.class);
            var cases = factory.getRepository(CaseRepository.class);
            var enforcement = mock(EnforcementService.class);
            var audit = mock(DecisionService.ModerationAuditPort.class);
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            var appealService = new AppealService(appeals, decisions, cases, enforcement, audit, clock);
            var currentRoles = mock(com.nexora.identity.api.CurrentRoleAuthority.class);
            when(currentRoles.lockCurrentRole(any(), any())).thenReturn(true);
            when(currentRoles.hasCurrentRole(any(), any())).thenReturn(true);
            var decisionService = new DecisionService(cases, decisions, enforcement, audit, clock, () -> false,
                    mock(com.nexora.communities.api.CommunityAccess.class), currentRoles, new WellbeingOptOutStore(jdbc));
            when(enforcement.apply(any(), any(), any())).thenReturn(
                    new EnforcementService.Applied(List.of(), List.of(), null, null));

            // Appeal wins: confirmation must wait, see reversedAt committed, and never apply the ban.
            Fixture appealFirst = fixture(jdbc, tx, decisions, appeals, caseIds, DecisionEntity.Action.PERMANENT_BAN);
            Gate reversalGate = new Gate();
            doAnswer(invocation -> reversalGate.pause()).when(audit).recordAppealOutcome(any(), any(), any());
            ErrorCode refused = race(reversalGate,
                    () -> tx.executeWithoutResult(status -> appealService.decide(FIRST, appealFirst.appealId(),
                            "OVERTURNED", "Synthetic independent correction.")),
                    () -> tx.executeWithoutResult(status -> decisionService.confirm(SECOND, appealFirst.decisionId())));
            assertThat(refused).isEqualTo(ErrorCode.CONFLICT);
            verify(enforcement, never()).apply(any(), any(), any());
            verify(enforcement).reverse(any(), any(), any());
            assertState(jdbc, appealFirst, false, true);

            // Confirmation wins: the appeal waits and then reverses the enforcement already committed.
            clearInvocations(enforcement);
            reset(audit);
            Fixture confirmFirst = fixture(jdbc, tx, decisions, appeals, caseIds, DecisionEntity.Action.PERMANENT_BAN);
            Gate confirmGate = new Gate();
            doAnswer(invocation -> confirmGate.pause()).when(audit).recordConfirmation(any(), any());
            assertThat(race(confirmGate,
                    () -> tx.executeWithoutResult(status -> decisionService.confirm(FIRST, confirmFirst.decisionId())),
                    () -> tx.executeWithoutResult(status -> appealService.decide(SECOND, confirmFirst.appealId(),
                            "OVERTURNED", "Synthetic independent correction.")))).isNull();
            var ordered = inOrder(enforcement);
            ordered.verify(enforcement).apply(any(), any(), any());
            ordered.verify(enforcement).reverse(any(), any(), any());
            ordered.verifyNoMoreInteractions();
            assertState(jdbc, confirmFirst, true, true);
            assertThatThrownBy(() -> tx.executeWithoutResult(status ->
                    decisionService.confirm(FIRST, confirmFirst.decisionId())))
                    .isInstanceOf(NexoraException.class)
                    .satisfies(error -> assertThat(((NexoraException) error).code()).isEqualTo(ErrorCode.CONFLICT));
            verify(enforcement).apply(any(), any(), any());

            // Simultaneous confirmations: both legitimate requests succeed, exactly one applies.
            clearInvocations(enforcement);
            reset(audit);
            Fixture doubleConfirm = fixture(jdbc, tx, decisions, appeals, caseIds, DecisionEntity.Action.PERMANENT_BAN);
            Gate doubleGate = new Gate();
            doAnswer(invocation -> doubleGate.pause()).when(audit).recordConfirmation(any(), any());
            assertThat(race(doubleGate,
                    () -> tx.executeWithoutResult(status -> decisionService.confirm(FIRST, doubleConfirm.decisionId())),
                    () -> tx.executeWithoutResult(status -> decisionService.confirm(SECOND, doubleConfirm.decisionId()))))
                    .isNull();
            verify(enforcement).apply(any(), any(), any());
            verify(audit).recordConfirmation(any(), any());
            assertState(jdbc, doubleConfirm, true, false);
            assertThat(jdbc.queryForObject("SELECT confirmed_by FROM moderation_decision WHERE id = ?",
                    UUID.class, doubleConfirm.decisionId())).isEqualTo(FIRST.userId());

            // A lesser decision already applies in decide(); a confirmation must never reapply it.
            clearInvocations(enforcement);
            Fixture warning = fixture(jdbc, tx, decisions, appeals, caseIds, DecisionEntity.Action.WARNING);
            assertThatThrownBy(() -> tx.executeWithoutResult(status -> decisionService.confirm(FIRST, warning.decisionId())))
                    .isInstanceOf(NexoraException.class)
                    .satisfies(error -> assertThat(((NexoraException) error).code()).isEqualTo(ErrorCode.CONFLICT));
            verify(enforcement, never()).apply(any(), any(), any());
            assertState(jdbc, warning, false, false);
        } finally {
            for (UUID caseId : caseIds) {
                jdbc.update("DELETE FROM moderation_case WHERE id = ?", caseId);
            }
        }
    }

    private static Fixture fixture(JdbcTemplate jdbc, TransactionTemplate tx, DecisionRepository decisions,
                                   AppealRepository appeals, List<UUID> caseIds, DecisionEntity.Action action) {
        UUID caseId = UUID.randomUUID(), subject = UUID.randomUUID(), decisionId = UUID.randomUUID();
        UUID appealId = UUID.randomUUID(), original = UUID.randomUUID();
        caseIds.add(caseId);
        jdbc.update("""
                INSERT INTO moderation_case (id, reason, severity, queue_name, status, subject_user_id,
                                             sla_deadline, created_at)
                VALUES (?, 'HARASSMENT_OR_BULLYING', 4, 'SEV_HIGH', 'DECIDED', ?, ?, ?)
                """, caseId, subject, Timestamp.from(NOW.plus(Duration.ofDays(7))), Timestamp.from(NOW));
        tx.executeWithoutResult(status -> {
            decisions.save(new DecisionEntity(decisionId, caseId, original, action, 1,
                    "harassment.targeted-abuse", "Synthetic rationale", null,
                    action.defaultStrikeWeight(4), subject, null, NOW));
            appeals.save(new AppealEntity(appealId, decisionId, subject, "Synthetic statement", "OTHER",
                    NOW, NOW.plus(Duration.ofDays(7))));
        });
        return new Fixture(decisionId, appealId);
    }

    private static void assertState(JdbcTemplate jdbc, Fixture fixture, boolean confirmed, boolean reversed) {
        assertThat(jdbc.queryForObject("SELECT confirmed_at IS NOT NULL FROM moderation_decision WHERE id = ?",
                Boolean.class, fixture.decisionId())).isEqualTo(confirmed);
        assertThat(jdbc.queryForObject("SELECT reversed_at IS NOT NULL FROM moderation_decision WHERE id = ?",
                Boolean.class, fixture.decisionId())).isEqualTo(reversed);
    }

    private static ErrorCode race(Gate gate, Runnable first, Runnable second) throws Exception {
        var workers = Executors.newFixedThreadPool(2);
        var started = new CountDownLatch(1);
        try {
            var firstFuture = workers.submit(first);
            assertThat(gate.entered.await(30, TimeUnit.SECONDS)).isTrue();
            var secondFuture = workers.submit(() -> {
                started.countDown();
                try {
                    second.run();
                    return null;
                } catch (NexoraException error) {
                    return error.code();
                }
            });
            assertThat(started.await(5, TimeUnit.SECONDS)).isTrue();
            assertThatThrownBy(() -> secondFuture.get(250, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            gate.release.countDown();
            firstFuture.get(30, TimeUnit.SECONDS);
            return secondFuture.get(30, TimeUnit.SECONDS);
        } finally {
            gate.release.countDown();
            workers.shutdownNow();
            workers.awaitTermination(30, TimeUnit.SECONDS);
        }
    }

    private record Fixture(UUID decisionId, UUID appealId) {}

    private static final class Gate {
        final CountDownLatch entered = new CountDownLatch(1);
        final CountDownLatch release = new CountDownLatch(1);

        Object pause() throws InterruptedException {
            entered.countDown();
            if (!release.await(30, TimeUnit.SECONDS)) throw new AssertionError("Transaction was not released");
            return null;
        }
    }

    private static NexoraPrincipal senior(UUID userId) {
        return new NexoraPrincipal(userId, UUID.randomUUID(), Set.of(Role.SENIOR_MODERATOR),
                Set.of(Permission.APPEALS_APPEAL_DECIDE, Permission.APPEALS_APPEAL_DECIDE_SEVERE,
                        Permission.MODERATION_DECISION_CREATE_SEVERE, Permission.MODERATION_USER_BAN),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }
}
