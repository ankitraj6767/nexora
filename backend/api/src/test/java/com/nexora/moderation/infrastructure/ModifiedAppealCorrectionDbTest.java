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
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** A real case reopened by an actual MODIFIED appeal, including queue claim and persisted correction link. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ModifiedAppealCorrectionDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final String RULE = "harassment.targeted-abuse";

    @Test
    void modifiedAppealCanOnlyRecordAnIndependentLesserDecision() {
        var source = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(source);
        var config = new Configuration().addAnnotatedClass(CaseEntity.class)
                .addAnnotatedClass(DecisionEntity.class).addAnnotatedClass(AppealEntity.class)
                .addAnnotatedClass(ReportEntity.class);
        config.getProperties().put("hibernate.connection.datasource", source);
        config.setProperty("hibernate.hbm2ddl.auto", "validate");

        UUID caseId = UUID.randomUUID(), appellant = UUID.randomUUID(), originalId = UUID.randomUUID();
        UUID appealId = UUID.randomUUID(), originalReviewer = UUID.randomUUID();
        NexoraPrincipal reviewer = senior(UUID.randomUUID());
        Instant originalAt = NOW.minus(Duration.ofHours(1));

        jdbc.update("""
                INSERT INTO moderation_case (id, reason, severity, queue_name, status, subject_user_id,
                                             sla_deadline, created_at)
                VALUES (?, 'HARASSMENT_OR_BULLYING', 4, 'SEV_HIGH', 'DECIDED', ?, ?, ?)
                """, caseId, appellant, Timestamp.from(NOW.plus(Duration.ofDays(7))), Timestamp.from(originalAt));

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
            var decisionService = new DecisionService(cases, decisions, enforcement, audit, clock, () -> false, org.mockito.Mockito.mock(com.nexora.communities.api.CommunityAccess.class), org.mockito.Mockito.mock(com.nexora.identity.api.CurrentRoleAuthority.class), new WellbeingOptOutStore(jdbc));
            when(enforcement.apply(any(), any(), any())).thenReturn(
                    new EnforcementService.Applied(List.of(), List.of(), null, null));

            tx.executeWithoutResult(status -> {
                em.persist(new DecisionEntity(originalId, caseId, originalReviewer,
                        DecisionEntity.Action.TEMPORARY_SUSPENSION, 1, RULE, "Synthetic original",
                        7200, 1, appellant, null, originalAt));
                em.persist(new AppealEntity(appealId, originalId, appellant, "Synthetic appeal", "OTHER",
                        NOW, NOW.plus(Duration.ofDays(7))));
            });
            tx.executeWithoutResult(status -> appealService.decide(reviewer, appealId, "MODIFIED",
                    "Synthetic reduction: the original action was disproportionate."));

            assertThat(jdbc.queryForObject("SELECT status FROM moderation_case WHERE id = ?", String.class, caseId))
                    .isEqualTo("REOPENED");
            List<DecisionEntity> pending = tx.execute(status -> decisions.findPendingAppealCorrections(caseId));
            assertThat(pending).extracting(DecisionEntity::getId).containsExactly(originalId);

            // Even an original decider with a fresh valid claim cannot issue the correction.
            UUID originalLock = tx.execute(status -> cases.findByIdForUpdate(caseId).orElseThrow()
                    .claim(originalReviewer, NOW));
            assertThatThrownBy(() -> tx.execute(status -> decisionService.decide(senior(originalReviewer),
                    caseId, command("WARNING", originalLock, null, null, null))))
                    .isInstanceOf(NexoraException.class)
                    .satisfies(error -> assertThat(((NexoraException) error).code()).isEqualTo(ErrorCode.FORBIDDEN));

            UUID lock = tx.execute(status -> {
                var current = cases.findByIdForUpdate(caseId).orElseThrow();
                current.release();
                return current.claim(reviewer.userId(), NOW);
            });
            // A claim changes the case to IN_REVIEW. The guard is derived from durable appeal history.
            assertThat(jdbc.queryForObject("SELECT status FROM moderation_case WHERE id = ?", String.class, caseId))
                    .isEqualTo("IN_REVIEW");

            for (var invalid : List.of(
                    command("TEMPORARY_SUSPENSION", lock, 1800, null, null),
                    command("PERMANENT_BAN", lock, null, null, null),
                    command("WARNING", lock, null, 2, null),
                    command("FEATURE_RESTRICTION", lock, 7200, null, null),
                    command("WARNING", lock, null, null, UUID.randomUUID()))) {
                assertThatThrownBy(() -> tx.execute(status -> decisionService.decide(reviewer, caseId, invalid)))
                        .isInstanceOf(NexoraException.class)
                        .satisfies(error -> assertThat(((NexoraException) error).code())
                                .isEqualTo(ErrorCode.VALIDATION_FAILED));
            }
            verify(enforcement, never()).apply(any(), any(), any());
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM moderation_decision WHERE case_id = ?",
                    Long.class, caseId)).isEqualTo(1L);

            // No caller-supplied link; server must assign the exact persisted original.
            var replacement = tx.execute(status -> decisionService.decide(reviewer, caseId,
                    command("FEATURE_RESTRICTION", lock, 1800, null, null)));
            assertThat(replacement).isNotNull();
            var stored = tx.execute(status -> decisions.findById(replacement.decisionId()).orElseThrow());
            assertThat(stored.getSupersedesDecisionId()).isEqualTo(originalId);
            assertThat(stored.getStrikeDelta()).isEqualTo(1); // original weight, not the severity-4 default of 2
            assertThat(stored.getDurationSeconds()).isEqualTo(1800);
            List<DecisionEntity> remaining = tx.execute(status -> decisions.findPendingAppealCorrections(caseId));
            assertThat(remaining).isEmpty();
            assertThat(jdbc.queryForObject("SELECT outcome FROM moderation_appeal WHERE id = ?", String.class,
                    appealId)).isEqualTo("MODIFIED");

            assertThatThrownBy(() -> tx.execute(status -> decisionService.decide(reviewer, caseId,
                    command("WARNING", lock, null, null, null)))).isInstanceOf(NexoraException.class);
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM moderation_decision WHERE case_id = ?",
                    Long.class, caseId)).isEqualTo(2L);
            verify(enforcement).apply(any(), any(), any());
        } finally {
            jdbc.update("DELETE FROM moderation_case WHERE id = ?", caseId);
        }
    }

    private static DecisionService.Command command(String action, UUID lock, Integer duration, Integer strike,
                                                   UUID supersedes) {
        return new DecisionService.Command(action, lock, RULE, "Synthetic correction", duration, strike, supersedes);
    }

    private static NexoraPrincipal senior(UUID userId) {
        return new NexoraPrincipal(userId, UUID.randomUUID(), Set.of(Role.SENIOR_MODERATOR),
                Set.of(Permission.APPEALS_APPEAL_DECIDE, Permission.APPEALS_APPEAL_DECIDE_SEVERE,
                        Permission.MODERATION_DECISION_CREATE_SEVERE, Permission.MODERATION_USER_BAN,
                        Permission.MODERATION_USER_SUSPEND),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }
}
