package com.nexora.moderation.infrastructure;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.domain.AppealEntity;
import com.nexora.moderation.domain.CaseEntity;
import com.nexora.moderation.domain.CaseService;
import com.nexora.moderation.domain.DecisionEntity;
import com.nexora.moderation.domain.DecisionService;
import com.nexora.moderation.domain.EnforcementService;
import com.nexora.moderation.domain.ReportEntity;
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

import java.lang.reflect.RecordComponent;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Persisted subject/reporter conflicts, actual queue predicates and direct legacy claim refusal. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ReviewerConflictDbTest {
    private static final String QUEUE = "LOW_CREDIBILITY";
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final NexoraPrincipal FIRST = moderator(UUID.randomUUID());
    private static final NexoraPrincipal SECOND = moderator(UUID.randomUUID());

    @Test
    void subjectAndReporterCannotClaimOrDecideWhileUnrelatedReviewerCan() {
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
            var cases = factory.getRepository(CaseRepository.class);
            var decisions = factory.getRepository(DecisionRepository.class);
            var reports = factory.getRepository(ReportRepository.class);
            var enforcement = mock(EnforcementService.class);
            var decisionAudit = mock(DecisionService.ModerationAuditPort.class);
            var optOuts = mock(CaseService.WellbeingOptOutRepositoryPort.class);
            when(optOuts.activeCategoriesFor(any(), any())).thenReturn(Set.of());
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            var caseService = new CaseService(cases, reports, decisions, mock(StrikeRepository.class), optOuts,
                    mock(AccountDirectory.class), mock(ModerationQueryStore.class), mock(AuditRecorder.class), clock);
            var decisionService = new DecisionService(cases, decisions, enforcement, decisionAudit, clock, () -> false, org.mockito.Mockito.mock(com.nexora.communities.api.CommunityAccess.class), org.mockito.Mockito.mock(com.nexora.identity.api.CurrentRoleAuthority.class), new WellbeingOptOutStore(jdbc));
            when(enforcement.apply(any(), any(), any())).thenReturn(
                    new EnforcementService.Applied(List.of(), List.of(), null, null));

            Fixture reported = fixture(jdbc, caseIds, UUID.randomUUID(), QUEUE, 100);
            Fixture subject = fixture(jdbc, caseIds, FIRST.userId(), QUEUE, 99);
            Fixture unrelated = fixture(jdbc, caseIds, UUID.randomUUID(), QUEUE, 98);
            UUID independentReporter = UUID.randomUUID();

            tx.executeWithoutResult(status -> {
                ReportEntity withdrawn = report(reported, FIRST.userId(), "Synthetic own report");
                withdrawn.withdraw(NOW);
                reports.save(withdrawn);
                reports.save(report(unrelated, independentReporter, "Synthetic unrelated report"));
            });

            // Visible depth shares both conflicts, and a specialist queue is absent for a moderator.
            Fixture hiddenQueue = fixture(jdbc, caseIds, UUID.randomUUID(), "LEGAL_ORDERS", 100);
            List<CaseService.QueueSummary> scoped = tx.execute(status -> caseService.queueSummaries(FIRST));
            assertThat(scoped).filteredOn(q -> q.queueName().equals(QUEUE)).singleElement()
                    .satisfies(q -> assertThat(q.depth()).isEqualTo(1));
            assertThat(scoped).noneMatch(q -> q.queueName().equals("LEGAL_ORDERS"));
            when(optOuts.activeCategoriesFor(eq(FIRST.userId()), any())).thenReturn(Set.of("SPAM"));
            List<CaseService.QueueSummary> opted = tx.execute(status -> caseService.queueSummaries(FIRST));
            assertThat(opted).noneMatch(q -> q.queueName().equals(QUEUE));
            when(optOuts.activeCategoriesFor(eq(FIRST.userId()), any())).thenReturn(Set.of());
            List<CaseService.QueueSummary> otherScope = tx.execute(status -> caseService.queueSummaries(SECOND));
            assertThat(otherScope).filteredOn(q -> q.queueName().equals(QUEUE)).singleElement()
                    .satisfies(q -> assertThat(q.depth()).isEqualTo(3));
            assertThat(jdbc.queryForObject("SELECT assignee_id IS NULL FROM moderation_case WHERE id=?",
                    Boolean.class, hiddenQueue.id())).isTrue();

            // The first reviewer sees only an eligible case; a withdrawn report still makes them interested.
            List<CaseService.CaseSummary> peeked = tx.execute(status ->
                    caseService.peek(FIRST, QUEUE, 20));
            assertThat(peeked).extracting(CaseService.CaseSummary::caseId).containsExactly(unrelated.id());
            // The actual admin keyset-paged queue uses its own SQL read path; it must be equally filtered.
            var queryStore = new ModerationQueryStore(jdbc);
            assertThat(queryStore.queueCases(QUEUE, FIRST.userId(), Set.of("__NONE__"),
                    null, null, 20)).extracting(ModerationQueryStore.QueueKeyed::id).containsExactly(unrelated.id());
            assertThat(queryStore.queuePage(QUEUE, FIRST.userId(), Set.of("__NONE__"), null, 0, 20))
                    .containsExactly(unrelated.id());
            var claim = tx.execute(status -> caseService.claimNext(FIRST, QUEUE).orElseThrow());
            assertThat(claim.detail().summary().caseId()).isEqualTo(unrelated.id());
            assertThat(claim.detail().reports()).hasSize(1);
            assertThat(claim.detail().reports().getFirst().detail()).isEqualTo("Synthetic unrelated report");
            assertThat(Arrays.stream(CaseService.ReportedDetail.class.getRecordComponents())
                    .map(RecordComponent::getName)).containsExactly("reason", "detail", "withdrawn", "createdAt");

            // A report can be filed after a valid claim. A direct decision must recheck the stored conflict.
            tx.executeWithoutResult(status -> {
                cases.findByIdForUpdate(unrelated.id()).orElseThrow();
                reports.save(report(unrelated, FIRST.userId(), "Synthetic report after claim"));
            });
            assertForbidden(() -> tx.execute(status ->
                    decisionService.decide(FIRST, unrelated.id(), command(claim.lockToken()))));
            tx.executeWithoutResult(status -> caseService.release(FIRST, unrelated.id()));

            // Simulate legacy claims predating the queue predicate; both valid tokens are denied on decide.
            for (Fixture conflicted : List.of(reported, subject)) {
                UUID stale = tx.execute(status -> cases.findByIdForUpdate(conflicted.id()).orElseThrow()
                        .claim(FIRST.userId(), NOW));
                assertForbidden(() -> tx.execute(status ->
                        decisionService.decide(FIRST, conflicted.id(), command(stale))));
                // Release remains safe and must be available to a conflicted reviewer.
                tx.executeWithoutResult(status -> caseService.release(FIRST, conflicted.id()));
                assertThat(jdbc.queryForObject("SELECT status FROM moderation_case WHERE id = ?",
                        String.class, conflicted.id())).isEqualTo("OPEN");
            }
            var noEligible = tx.execute(status -> caseService.claimNext(FIRST, QUEUE));
            assertThat(noEligible).isEmpty();
            verify(enforcement, never()).apply(any(), any(), any());

            // The unrelated reviewer can claim and decide the same case, with no reporter identifier exposed.
            var independent = tx.execute(status -> caseService.claimNext(SECOND, QUEUE).orElseThrow());
            assertThat(independent.detail().summary().caseId()).isEqualTo(reported.id());
            assertThat(independent.detail().reports()).hasSize(1);
            var outcome = tx.execute(status -> decisionService.decide(SECOND, reported.id(),
                    command(independent.lockToken())));
            assertThat(outcome).isNotNull();
            assertThat(jdbc.queryForObject("SELECT decided_by FROM moderation_decision WHERE id = ?",
                    UUID.class, outcome.decisionId())).isEqualTo(SECOND.userId());
            verify(enforcement).apply(any(), any(), any());

            // A former senior reviewer holding a critical case after demotion can relinquish their claim
            // but cannot decide or redirect the specialist case.
            Fixture critical = fixture(jdbc, caseIds, UUID.randomUUID(), "SEV_CRITICAL", 100);
            UUID oldRoleToken = tx.execute(status -> cases.findByIdForUpdate(critical.id()).orElseThrow()
                    .claim(FIRST.userId(), NOW));
            assertForbidden(() -> tx.execute(status ->
                    decisionService.decide(FIRST, critical.id(), command(oldRoleToken))));
            assertForbidden(() -> tx.executeWithoutResult(status ->
                    caseService.escalate(FIRST, critical.id(), "Synthetic routing")));
            tx.executeWithoutResult(status -> caseService.release(FIRST, critical.id()));
            assertThat(jdbc.queryForObject("SELECT status FROM moderation_case WHERE id = ?",
                    String.class, critical.id())).isEqualTo("OPEN");
            verify(enforcement).apply(any(), any(), any());
        } finally {
            for (UUID caseId : caseIds) jdbc.update("DELETE FROM moderation_case WHERE id = ?", caseId);
        }
    }

    private static void assertForbidden(Runnable action) {
        assertThatThrownBy(action::run).isInstanceOfSatisfying(NexoraException.class,
                error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));
    }

    private static Fixture fixture(JdbcTemplate jdbc, List<UUID> ids, UUID subject, String queue, int priority) {
        UUID id = UUID.randomUUID(), target = UUID.randomUUID();
        ids.add(id);
        jdbc.update("""
                INSERT INTO moderation_case (id, reason, severity, queue_name, status, subject_user_id,
                                             target_type, target_id, priority_score, sla_deadline, created_at)
                VALUES (?, 'SPAM', 2, ?, 'OPEN', ?, 'POST', ?, ?, ?, ?)
                """, id, queue, subject, target, priority, Timestamp.from(NOW.plusSeconds(3600)), Timestamp.from(NOW));
        return new Fixture(id, target, subject);
    }

    private static ReportEntity report(Fixture fixture, UUID reporter, String statement) {
        return new ReportEntity(UUID.randomUUID(), fixture.id(), reporter, ReportReason.SPAM,
                "POST", fixture.target(), fixture.subject(), statement, false, null, NOW);
    }

    private record Fixture(UUID id, UUID target, UUID subject) {}

    private static DecisionService.Command command(UUID token) {
        return new DecisionService.Command("WARNING", token, "spam.unsolicited-bulk-content",
                "Synthetic review", null, null, null);
    }

    private static NexoraPrincipal moderator(UUID userId) {
        return new NexoraPrincipal(userId, UUID.randomUUID(), Set.of(Role.MODERATOR),
                Set.of(Permission.MODERATION_CONTENT_REMOVE), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T3, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("password", "totp"), null, null, "en", null);
    }
}
