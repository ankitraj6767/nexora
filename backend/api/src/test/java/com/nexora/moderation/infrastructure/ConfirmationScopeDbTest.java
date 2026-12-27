package com.nexora.moderation.infrastructure;

import com.nexora.identity.domain.CurrentRoleAuthorityService;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.domain.*;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.identity.api.RolePermissions;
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
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

/** Disposable PostgreSQL current grants, current reviewer preferences and exact durable confirmation receipt. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ConfirmationScopeDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T12:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    @Test
    void onlyCurrentIndependentReviewerCanSeeOrConfirmEligiblePendingDecisions() {
        try (var f = new Fixture()) {
            var reviewer = f.staff(Role.SENIOR_MODERATOR);
            var tsa = f.staff(Role.TRUST_SAFETY_ADMIN);
            // The principal still has a cached higher role; primary only has SENIOR_MODERATOR.
            var staleHigher = principal(reviewer.userId(), Set.of(Role.SENIOR_MODERATOR, Role.TRUST_SAFETY_ADMIN));
            UUID issuer = UUID.randomUUID(), subject = UUID.randomUUID();
            var allowed = f.pending("SEV_HIGH", issuer, subject);
            var own = f.pending("SEV_HIGH", reviewer.userId(), subject);
            var againstSelf = f.pending("SEV_HIGH", issuer, reviewer.userId());
            var reported = f.pending("SEV_HIGH", issuer, subject);
            f.report(reported, reviewer.userId(), ReportReason.SPAM, true);
            var mixed = f.pending("SEV_HIGH", issuer, subject);
            f.report(mixed, UUID.randomUUID(), ReportReason.GRAPHIC_VIOLENCE, true);
            var legal = f.pending("LEGAL_ORDERS", issuer, subject);
            f.tx.executeWithoutResult(s -> f.wellbeing.optOut(reviewer, WellbeingService.Category.GRAPHIC_VIOLENCE));

            List<UUID> visible = f.pendingFor(staleHigher);
            assertThat(visible).contains(allowed.decisionId())
                    .doesNotContain(own.decisionId(), againstSelf.decisionId(), reported.decisionId(),
                            mixed.decisionId(), legal.decisionId());
            assertThat(f.pendingFor(tsa)).contains(legal.decisionId(), mixed.decisionId(), reported.decisionId());
            f.refused(staleHigher, own, ErrorCode.FORBIDDEN);
            f.refused(staleHigher, againstSelf, ErrorCode.FORBIDDEN);
            f.refused(staleHigher, reported, ErrorCode.FORBIDDEN);
            f.refused(staleHigher, mixed, ErrorCode.CASE_NOT_FOUND);
            f.refused(staleHigher, legal, ErrorCode.FORBIDDEN);
            verifyNoInteractions(f.enforcement, f.audit);
            f.confirm(staleHigher, allowed);
            f.confirm(staleHigher, allowed);
            assertThat(f.confirmedBy(allowed)).isEqualTo(reviewer.userId());
            verify(f.enforcement, times(1)).apply(any(), any(), any());
            verify(f.audit, times(1)).recordConfirmation(any(), any());
            f.confirm(tsa, legal);
            assertThat(f.confirmedBy(legal)).isEqualTo(tsa.userId());
            assertThat(f.confirmedBy(mixed)).isNull();
            f.confirm(tsa, mixed);
            f.tx.executeWithoutResult(s -> f.wellbeing.optOut(tsa, WellbeingService.Category.GRAPHIC_VIOLENCE));
            // No unauthorized idempotent receipt for an already-applied, now opted-out case.
            f.refused(tsa, mixed, ErrorCode.CASE_NOT_FOUND);
            verify(f.enforcement, times(3)).apply(any(), any(), any());
        }
    }

    @Test
    void committedPreferenceAndRoleRevocationWinBeforeFirstConfirmationButAuthorizedConfirmationHoldsGrant() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var reviewer = f.staff(Role.SENIOR_MODERATOR);
            UUID issuer = UUID.randomUUID(), subject = UUID.randomUUID();
            var mixed = f.pending("SEV_HIGH", issuer, subject);
            f.report(mixed, UUID.randomUUID(), ReportReason.GRAPHIC_VIOLENCE, false);
            var preferenceWritten = new CountDownLatch(1);
            var preferenceCommit = new CountDownLatch(1);
            var waitingPid = new AtomicInteger();
            var setting = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                f.wellbeing.optOut(reviewer, WellbeingService.Category.GRAPHIC_VIOLENCE);
                preferenceWritten.countDown();
                await(preferenceCommit);
            }));
            try {
                assertThat(preferenceWritten.await(30, TimeUnit.SECONDS)).isTrue();
                var confirming = pool.submit(() -> f.confirmCode(reviewer, mixed, waitingPid));
                f.awaitBlocked(waitingPid);
                preferenceCommit.countDown();
                setting.get(30, TimeUnit.SECONDS);
                assertThat(confirming.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.CASE_NOT_FOUND);
            } finally {
                preferenceCommit.countDown();
            }
            assertThat(f.confirmedBy(mixed)).isNull();
            verifyNoInteractions(f.enforcement, f.audit);

            var next = f.pending("SEV_HIGH", issuer, subject);
            var revoked = new CountDownLatch(1);
            var revokeCommit = new CountDownLatch(1);
            waitingPid.set(0);
            var revoking = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                f.revoke(reviewer);
                revoked.countDown();
                await(revokeCommit);
            }));
            try {
                assertThat(revoked.await(30, TimeUnit.SECONDS)).isTrue();
                var confirming = pool.submit(() -> f.confirmCode(reviewer, next, waitingPid));
                f.awaitBlocked(waitingPid);
                revokeCommit.countDown();
                revoking.get(30, TimeUnit.SECONDS);
                assertThat(confirming.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.FORBIDDEN);
            } finally {
                revokeCommit.countDown();
            }
            assertThat(f.confirmedBy(next)).isNull();
            assertThatThrownBy(() -> f.pendingFor(reviewer)).isInstanceOfSatisfying(
                    NexoraException.class, error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));
            verifyNoInteractions(f.enforcement, f.audit);

            f.grant(reviewer);
            var applied = new CountDownLatch(1);
            var confirmCommit = new CountDownLatch(1);
            waitingPid.set(0);
            doAnswer(call -> { applied.countDown(); await(confirmCommit); return null; })
                    .when(f.audit).recordConfirmation(any(), any());
            var confirming = pool.submit(() -> f.confirm(reviewer, next));
            try {
                assertThat(applied.await(30, TimeUnit.SECONDS)).isTrue();
                var removing = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                    waitingPid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                    f.revoke(reviewer);
                }));
                f.awaitBlocked(waitingPid);
                confirmCommit.countDown();
                confirming.get(30, TimeUnit.SECONDS);
                removing.get(30, TimeUnit.SECONDS);
            } finally {
                confirmCommit.countDown();
            }
            assertThat(f.confirmedBy(next)).isEqualTo(reviewer.userId());
            f.refused(reviewer, next, ErrorCode.FORBIDDEN);
            verify(f.enforcement, times(1)).apply(any(), any(), any());
            verify(f.audit, times(1)).recordConfirmation(any(), any());
        }
    }

    @Test
    void staleHeldDecisionCannotProceedAfterCommittedOwnPreferenceButSafeReleaseAndOtherCaseRemain() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var reviewer = f.staff(Role.SENIOR_MODERATOR);
            var mixed = f.claimed(reviewer);
            var safe = f.claimed(reviewer);
            f.report(new Pending(mixed.caseId(), null, mixed.target()), UUID.randomUUID(),
                    ReportReason.GRAPHIC_VIOLENCE, true);
            var preferenceWritten = new CountDownLatch(1);
            var preferenceCommit = new CountDownLatch(1);
            var waitingPid = new AtomicInteger();
            var setting = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                f.wellbeing.optOut(reviewer, WellbeingService.Category.GRAPHIC_VIOLENCE);
                preferenceWritten.countDown();
                await(preferenceCommit);
            }));
            try {
                assertThat(preferenceWritten.await(30, TimeUnit.SECONDS)).isTrue();
                var deciding = pool.submit(() -> {
                    try {
                        f.tx.executeWithoutResult(s -> {
                            waitingPid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                            f.service.decide(reviewer, mixed.caseId(), warning(mixed));
                        });
                        return null;
                    } catch (NexoraException error) {
                        return error.code();
                    }
                });
                f.awaitBlocked(waitingPid);
                preferenceCommit.countDown();
                setting.get(30, TimeUnit.SECONDS);
                assertThat(deciding.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.CASE_NOT_FOUND);
            } finally {
                preferenceCommit.countDown();
            }
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM moderation_decision WHERE case_id=?",
                    Integer.class, mixed.caseId())).isZero();
            assertThat(f.jdbc.queryForObject("SELECT status FROM moderation_case WHERE id=?",
                    String.class, mixed.caseId())).isEqualTo("IN_REVIEW");
            verifyNoInteractions(f.enforcement, f.audit);
            // Opt-out does not silently release a claim; the explicit safe release remains available.
            f.tx.executeWithoutResult(s -> f.caseService.release(reviewer, mixed.caseId()));
            assertThat(f.jdbc.queryForObject("SELECT status FROM moderation_case WHERE id=?",
                    String.class, mixed.caseId())).isEqualTo("OPEN");
            var outcome = f.tx.execute(s -> f.service.decide(reviewer, safe.caseId(), warning(safe)));
            assertThat(outcome.awaitingConfirmation()).isFalse();
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM moderation_decision WHERE case_id=?",
                    Integer.class, safe.caseId())).isOne();
            assertThat(f.jdbc.queryForObject("SELECT status FROM moderation_case WHERE id=?",
                    String.class, safe.caseId())).isEqualTo("DECIDED");
            verify(f.enforcement, times(1)).apply(any(), any(), any());
        }
    }

    @Test
    void documentedDirectCaseEvidenceScopeKeepsParticipantAndOtherClaimReadersOut() {
        try (var f = new Fixture()) {
            var holder = f.staff(Role.SENIOR_MODERATOR);
            var independent = f.staff(Role.SENIOR_MODERATOR);
            var reporter = f.staff(Role.SENIOR_MODERATOR);
            var subject = f.staff(Role.SENIOR_MODERATOR);
            var shared = f.claimed(holder);
            f.tx.executeWithoutResult(s -> f.caseService.release(holder, shared.caseId()));
            f.jdbc.update("UPDATE moderation_case SET subject_user_id=? WHERE id=?", subject.userId(), shared.caseId());
            f.report(new Pending(shared.caseId(), null, shared.target()), reporter.userId(), ReportReason.SPAM, true);
            var notes = new CaseNoteService(f.caseService, new ModerationQueryStore(f.jdbc),
                    mock(com.nexora.identity.api.AccountDirectory.class),
                    new com.nexora.platform.pagination.SignedCursor(com.nexora.testing.PropertiesFixture.defaults(), CLOCK),
                    mock(com.nexora.platform.security.audit.AuditRecorder.class), CLOCK);
            // The existing unassigned-note collaboration is deliberate and must remain.
            f.tx.execute(s -> notes.add(independent, shared.caseId(), "Synthetic independent working note."));
            assertThat(f.tx.execute(s -> f.caseService.read(independent, shared.caseId())).summary().caseId())
                    .isEqualTo(shared.caseId());
            assertThat(f.tx.execute(s -> notes.list(independent, shared.caseId(), null, 10)).items()).hasSize(1);

            // Record only refusal codes for the synthetic unauthorized reads, never any private evidence.
            org.assertj.core.api.SoftAssertions.assertSoftly(softly -> {
                softly.assertThat(refusal(() -> f.tx.execute(s -> f.caseService.read(reporter, shared.caseId()))))
                        .as("withdrawn reporter cannot read direct case evidence").isEqualTo(ErrorCode.CASE_NOT_FOUND);
                softly.assertThat(refusal(() -> f.tx.execute(s -> notes.list(reporter, shared.caseId(), null, 10))))
                        .as("withdrawn reporter cannot read internal notes").isEqualTo(ErrorCode.CASE_NOT_FOUND);
                softly.assertThat(refusal(() -> f.tx.execute(s -> f.caseService.read(subject, shared.caseId()))))
                        .as("subject cannot read direct case evidence").isEqualTo(ErrorCode.CASE_NOT_FOUND);
                softly.assertThat(refusal(() -> f.tx.execute(s -> notes.list(subject, shared.caseId(), null, 10))))
                        .as("subject cannot read internal notes").isEqualTo(ErrorCode.CASE_NOT_FOUND);

                f.tx.execute(s -> f.cases.findByIdForUpdate(shared.caseId()).orElseThrow().claim(holder.userId(), NOW));
                softly.assertThat(refusal(() -> f.tx.execute(s -> f.caseService.read(independent, shared.caseId()))))
                        .as("another reviewer's assigned case is not independent direct evidence").isEqualTo(ErrorCode.CASE_NOT_FOUND);
                softly.assertThat(refusal(() -> f.tx.execute(s -> notes.list(independent, shared.caseId(), null, 10))))
                        .as("another reviewer's assigned case notes are withheld").isEqualTo(ErrorCode.CASE_NOT_FOUND);
                softly.assertThat(f.tx.execute(s -> f.caseService.read(holder, shared.caseId())).summary().caseId())
                        .as("assigned holder retains direct evidence").isEqualTo(shared.caseId());
                softly.assertThat(f.tx.execute(s -> notes.list(holder, shared.caseId(), null, 10)).items()).hasSize(1);

                f.tx.executeWithoutResult(s -> f.cases.findByIdForUpdate(shared.caseId()).orElseThrow().markDecided(NOW));
                softly.assertThat(f.tx.execute(s -> f.caseService.read(independent, shared.caseId())).summary().caseId())
                        .as("independent reader of unassigned decided case still permitted").isEqualTo(shared.caseId());
                softly.assertThat(f.tx.execute(s -> notes.list(independent, shared.caseId(), null, 10)).items()).hasSize(1);
            });
        }
    }

    @Test
    void directReadWaitsForCurrentAssignmentAndRechecksTheCommittedOwner() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var holder = f.staff(Role.SENIOR_MODERATOR);
            var independent = f.staff(Role.SENIOR_MODERATOR);
            var shared = f.claimed(holder);
            f.tx.executeWithoutResult(s -> f.caseService.release(holder, shared.caseId()));
            var claimed = new CountDownLatch(1);
            var claimCommit = new CountDownLatch(1);
            var waitingPid = new AtomicInteger();
            var claiming = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                f.cases.findByIdForUpdate(shared.caseId()).orElseThrow().claim(holder.userId(), NOW);
                claimed.countDown();
                await(claimCommit);
            }));
            try {
                assertThat(claimed.await(30, TimeUnit.SECONDS)).isTrue();
                var reading = pool.submit(() -> refusal(() -> f.tx.execute(s -> {
                    waitingPid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                    return f.caseService.read(independent, shared.caseId());
                })));
                f.awaitBlocked(waitingPid);
                claimCommit.countDown();
                claiming.get(30, TimeUnit.SECONDS);
                assertThat(reading.get(30, TimeUnit.SECONDS)).isEqualTo(ErrorCode.CASE_NOT_FOUND);
            } finally {
                claimCommit.countDown();
            }
            assertThat(f.tx.execute(s -> f.caseService.read(holder, shared.caseId())).assignedToYou()).isTrue();
            assertThat(f.jdbc.queryForObject("SELECT assignee_id FROM moderation_case WHERE id=?",
                    UUID.class, shared.caseId())).isEqualTo(holder.userId());
        }
    }

    private static ErrorCode refusal(Runnable read) {
        try {
            read.run();
            return null;
        } catch (NexoraException error) {
            return error.code();
        }
    }

    private static DecisionService.Command warning(Claimed claimed) {
        return new DecisionService.Command("WARNING", claimed.lockToken(), "spam.synthetic-rule",
                "Synthetic decision", null, 0, null);
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(30, TimeUnit.SECONDS)) throw new AssertionError("Synthetic fixture timeout");
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new AssertionError(error);
        }
    }

    private static NexoraPrincipal principal(UUID id, Set<Role> roles) {
        var permissions = new java.util.HashSet<String>();
        roles.forEach(role -> permissions.addAll(RolePermissions.forRole(role)));
        return new NexoraPrincipal(id, UUID.randomUUID(), roles, permissions,
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }

    private record Pending(UUID caseId, UUID decisionId, UUID target) {}
    private record Claimed(UUID caseId, UUID target, UUID lockToken) {}

    private static final class Fixture implements AutoCloseable {
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CaseRepository cases;
        final DecisionRepository decisions;
        final ReportRepository reports;
        final CaseService caseService;
        final DecisionService service;
        final WellbeingService wellbeing;
        final EnforcementService enforcement = mock(EnforcementService.class);
        final DecisionService.ModerationAuditPort audit = mock(DecisionService.ModerationAuditPort.class);
        final List<UUID> caseIds = new ArrayList<>(), userIds = new ArrayList<>();

        Fixture() {
            var source = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(source);
            var cfg = new Configuration().addAnnotatedClass(CaseEntity.class)
                    .addAnnotatedClass(DecisionEntity.class).addAnnotatedClass(AppealEntity.class)
                    .addAnnotatedClass(ReportEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", source);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(source);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            cases = factory.getRepository(CaseRepository.class);
            decisions = factory.getRepository(DecisionRepository.class);
            reports = factory.getRepository(ReportRepository.class);
            var preferences = new WellbeingOptOutStore(jdbc);
            wellbeing = new WellbeingService(preferences, CLOCK);
            service = new DecisionService(cases, decisions, enforcement,
                    audit, CLOCK, () -> false, mock(com.nexora.communities.api.CommunityAccess.class),
                    new CurrentRoleAuthorityService(jdbc, CLOCK), preferences);
            caseService = new CaseService(cases, reports, decisions, mock(StrikeRepository.class),
                    preferences, mock(com.nexora.identity.api.AccountDirectory.class),
                    new ModerationQueryStore(jdbc), mock(com.nexora.platform.security.audit.AuditRecorder.class), CLOCK);
            when(enforcement.apply(any(), any(), any()))
                    .thenReturn(new EnforcementService.Applied(List.of(), List.of(), null, null));
        }

        NexoraPrincipal staff(Role role) {
            UUID id = UUID.randomUUID();
            userIds.add(id);
            String handle = "cf" + id.toString().replace("-", "").substring(0, 19);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                    VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW')
                    """, id, handle, handle, "Synthetic confirmation fixture");
            var principal = principal(id, Set.of(role));
            grant(principal);
            return principal;
        }

        void grant(NexoraPrincipal actor) {
            String role = actor.roles().iterator().next().name();
            jdbc.update("""
                    INSERT INTO identity_user_role(id,user_id,role,granted_at,expires_at)
                    VALUES (?,?,?,?,NULL)
                    """, UUID.randomUUID(), actor.userId(), role, Timestamp.from(NOW.minusSeconds(60)));
        }

        void revoke(NexoraPrincipal actor) {
            jdbc.update("DELETE FROM identity_user_role WHERE user_id=? AND role='SENIOR_MODERATOR'", actor.userId());
        }

        Claimed claimed(NexoraPrincipal reviewer) {
            UUID id = UUID.randomUUID(), target = UUID.randomUUID(), subject = UUID.randomUUID();
            caseIds.add(id);
            jdbc.update("""
                    INSERT INTO moderation_case(id,reason,severity,queue_name,status,subject_user_id,
                                                target_type,target_id,sla_deadline,created_at)
                    VALUES (?,'SPAM',2,'SEV_HIGH','OPEN',?,'POST',?,?,?)
                    """, id, subject, target, Timestamp.from(NOW.plusSeconds(3600)), Timestamp.from(NOW));
            UUID token = tx.execute(s -> cases.findByIdForUpdate(id).orElseThrow().claim(reviewer.userId(), NOW));
            return new Claimed(id, target, token);
        }

        Pending pending(String queue, UUID issuer, UUID subject) {
            UUID id = UUID.randomUUID(), decision = UUID.randomUUID(), target = UUID.randomUUID();
            caseIds.add(id);
            jdbc.update("""
                    INSERT INTO moderation_case(id,reason,severity,queue_name,status,subject_user_id,
                                                target_type,target_id,sla_deadline,created_at)
                    VALUES (?,'SPAM',4,?,'DECIDED',?,'POST',?,?,?)
                    """, id, queue, subject, target, Timestamp.from(NOW.plusSeconds(3600)), Timestamp.from(NOW));
            tx.executeWithoutResult(s -> decisions.save(new DecisionEntity(decision, id, issuer,
                    DecisionEntity.Action.PERMANENT_BAN, 1, "spam.synthetic-rule", "Synthetic decision",
                    null, 0, subject, null, NOW)));
            return new Pending(id, decision, target);
        }

        void report(Pending caseInfo, UUID reporter, ReportReason reason, boolean withdrawn) {
            tx.executeWithoutResult(s -> {
                var report = new ReportEntity(UUID.randomUUID(), caseInfo.caseId(), reporter, reason, "POST",
                        caseInfo.target(), null, "Synthetic report", false, null, NOW);
                if (withdrawn) report.withdraw(NOW);
                reports.save(report);
            });
        }

        List<UUID> pendingFor(NexoraPrincipal reviewer) {
            return tx.<List<DecisionService.Pending>>execute(s -> service.awaitingConfirmation(reviewer, 100))
                    .stream().map(DecisionService.Pending::decisionId).toList();
        }

        void confirm(NexoraPrincipal reviewer, Pending pending) {
            tx.executeWithoutResult(s -> service.confirm(reviewer, pending.decisionId()));
        }

        void refused(NexoraPrincipal reviewer, Pending pending, ErrorCode expected) {
            assertThatThrownBy(() -> confirm(reviewer, pending)).isInstanceOfSatisfying(
                    NexoraException.class, error -> assertThat(error.code()).isEqualTo(expected));
        }

        ErrorCode confirmCode(NexoraPrincipal reviewer, Pending pending, AtomicInteger pid) {
            try {
                tx.executeWithoutResult(s -> {
                    pid.set(jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                    service.confirm(reviewer, pending.decisionId());
                });
                return null;
            } catch (NexoraException error) {
                return error.code();
            }
        }

        void awaitBlocked(AtomicInteger pid) throws InterruptedException {
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
            while (System.nanoTime() < deadline) {
                if (pid.get() != 0 && Boolean.TRUE.equals(jdbc.queryForObject(
                        "SELECT cardinality(pg_blocking_pids(?)) > 0", Boolean.class, pid.get()))) return;
                Thread.sleep(25);
            }
            throw new AssertionError("Expected real PostgreSQL transaction lock contention");
        }

        UUID confirmedBy(Pending pending) {
            return jdbc.queryForObject("SELECT confirmed_by FROM moderation_decision WHERE id=?",
                    UUID.class, pending.decisionId());
        }

        @Override public void close() {
            emf.close();
            for (UUID id : caseIds) jdbc.update("DELETE FROM moderation_case WHERE id=?", id);
            for (UUID id : userIds) {
                jdbc.update("DELETE FROM moderation_wellbeing_optout WHERE user_id=?", id);
                jdbc.update("DELETE FROM identity_user WHERE id=?", id);
            }
        }
    }
}
