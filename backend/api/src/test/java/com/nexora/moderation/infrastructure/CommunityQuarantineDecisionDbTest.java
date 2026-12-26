package com.nexora.moderation.infrastructure;

import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.domain.CommunityAccessImpl;
import com.nexora.communities.domain.CommunityEntity;
import com.nexora.communities.domain.MembershipEntity;
import com.nexora.communities.domain.BanEntity;
import com.nexora.communities.infrastructure.*;
import com.nexora.identity.api.RolePermissions;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.*;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.domain.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.signal.SecuritySignals;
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

import java.time.*;
import java.util.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual synthetic case/decision/label/notice/outbox transactions; audit port mocked to assert invocation boundaries. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityQuarantineDecisionDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");
    private static final String OWNER_EXPLANATION = "Synthetic owner-facing explanation of the rule violation.";
    private static final String OWNER_REMEDIATION = "Review the community rules and remove violating content before appealing.";
    private static final String PRIVATE_RATIONALE = "Synthetic private reviewer note not meant for the recipient.";

    @Test void schemaReadinessIsDefaultOffAndRequiresPrimaryAndActualReceiptSchema() {
        try (var f = new Fixture()) {
            assertThat(new CommunityQuarantineSupport(false, "", f.jdbc).available()).isFalse();
            assertThat(new CommunityQuarantineSupport(true, "configured", f.jdbc).available()).isFalse();
            assertThat(new CommunityQuarantineSupport(true, "", f.jdbc).available()).isTrue();
            f.tx.executeWithoutResult(s -> {
                f.jdbc.execute("SET LOCAL search_path TO pg_catalog");
                assertThat(new CommunityQuarantineSupport(true, "", f.jdbc).available()).isFalse();
            });
        }
    }

    @Test void exactStaffAuthorityAndTwoPersonNoticeThenIndependentAppealWhenDisabled() {
        try (var f = new Fixture()) {
            Claimed c = f.claim("COMMUNITY");
            f.enabled.set(false);
            code(ErrorCode.NOT_IMPLEMENTED, () -> f.decide(c, f.reviewer, 86400, 0));
            f.enabled.set(true);
            var wrongRole = principal(f.reviewer.userId(), Role.SENIOR_MODERATOR);
            code(ErrorCode.FORBIDDEN, () -> f.decide(c, wrongRole, 86400, 0));
            code(ErrorCode.VALIDATION_FAILED, () -> f.decide(c, f.reviewer, 60, 0));
            code(ErrorCode.VALIDATION_FAILED, () -> f.decide(c, f.reviewer, 86400, 1));
            code(ErrorCode.VALIDATION_FAILED, () -> f.tx.execute(s -> f.service.decide(f.reviewer,c.id(),
                    new DecisionService.Command("COMMUNITY_QUARANTINE",c.lock(),"synthetic.rule",PRIVATE_RATIONALE,
                            86400,0,null,null,OWNER_REMEDIATION))));
            code(ErrorCode.VALIDATION_FAILED, () -> f.tx.execute(s -> f.service.decide(f.reviewer,c.id(),
                    new DecisionService.Command("COMMUNITY_QUARANTINE",c.lock(),"synthetic.rule",PRIVATE_RATIONALE,
                            86400,0,null,OWNER_EXPLANATION,"   "))));
            assertThat(f.decisionCount(c)).isZero();
            f.assertNoEffects(c);
            var issued = f.decide(c, f.reviewer, 86400, 0);
            assertThat(issued.awaitingConfirmation()).isTrue();
            f.assertDecisionFlags(c, issued.decisionId(), true, false, false);
            assertThat(f.tx.<List<DecisionService.Pending>>execute(s -> f.service.awaitingConfirmation(f.second, 10)))
                    .filteredOn(row -> row.decisionId().equals(issued.decisionId())).singleElement().satisfies(row -> {
                        assertThat(row.durationSeconds()).isEqualTo(86400);
                        assertThat(row.ownerExplanation()).isEqualTo(OWNER_EXPLANATION);
                        assertThat(row.ownerRemediation()).isEqualTo(OWNER_REMEDIATION);
                        assertThat(row.toString()).doesNotContain(PRIVATE_RATIONALE,OWNER_EXPLANATION,OWNER_REMEDIATION);
                    });
            assertThat(f.tx.<List<DecisionService.Pending>>execute(s -> f.service.awaitingConfirmation(
                    principal(f.second.userId(), Role.SENIOR_MODERATOR), 100))).extracting(DecisionService.Pending::decisionId)
                    .doesNotContain(issued.decisionId());
            f.assertNoEffects(c);
            assertThat(f.quarantined(c)).isFalse();
            code(ErrorCode.FORBIDDEN, () -> f.confirm(f.reviewer, issued.decisionId()));
            code(ErrorCode.FORBIDDEN, () -> f.confirm(principal(f.second.userId(), Role.SENIOR_MODERATOR), issued.decisionId()));
            f.enabled.set(false);
            code(ErrorCode.NOT_IMPLEMENTED, () -> f.confirm(f.second, issued.decisionId()));
            f.enabled.set(true);
            f.confirm(f.second, issued.decisionId());
            f.confirm(f.second, issued.decisionId());
            f.assertDecisionFlags(c, issued.decisionId(), true, true, false);
            assertThat(f.quarantined(c)).isTrue();
            assertThat(f.notices(c)).isOne();
            assertThat(f.outbox(c)).isOne();
            var ownStatus = f.tx.execute(s -> f.enforcement.statusFor(c.subject()));
            assertThat(ownStatus.notices()).singleElement().satisfies(notice -> {
                assertThat(notice.communityId()).isEqualTo(c.target());
                assertThat(notice.ownerExplanation()).isEqualTo(OWNER_EXPLANATION);
                assertThat(notice.ownerRemediation()).isEqualTo(OWNER_REMEDIATION);
                assertThat(notice.decisionId()).isEqualTo(issued.decisionId());
                assertThat(notice.toString()).doesNotContain(PRIVATE_RATIONALE,OWNER_EXPLANATION,OWNER_REMEDIATION);
            });
            assertThat(f.tx.execute(s -> f.enforcement.statusFor(UUID.randomUUID())).notices()).isEmpty();
            var ownerExport = f.export(c.subject());
            assertThat(ownerExport.rows.get("moderation_actions_against_you")).singleElement().satisfies(row -> {
                assertThat(row).containsEntry("quarantine_community_id",c.target())
                        .containsEntry("quarantine_owner_explanation",OWNER_EXPLANATION)
                        .containsEntry("quarantine_owner_remediation",OWNER_REMEDIATION)
                        .doesNotContainKeys("decision_id","rationale","decided_by");
                assertThat(row.toString()).doesNotContain(PRIVATE_RATIONALE);
            });
            assertThat(f.export(UUID.randomUUID()).rows.get("moderation_actions_against_you")).isEmpty();
            assertThat(f.jdbc.queryForObject("SELECT payload::text FROM platform_outbox_event WHERE aggregate_id=? AND event_type='moderation.EnforcementApplied'",
                    String.class,c.subject())).doesNotContain(PRIVATE_RATIONALE,OWNER_EXPLANATION,OWNER_REMEDIATION);
            assertThat(f.jdbc.queryForObject("SELECT expires_at FROM moderation_enforcement WHERE user_id=?",
                    java.sql.Timestamp.class,c.subject()).toInstant()).isEqualTo(NOW.plusSeconds(86400));
            assertThat(f.jdbc.queryForObject("SELECT quarantine_decision_id FROM communities_community WHERE id=?",
                    UUID.class,c.target())).isEqualTo(issued.decisionId());
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM moderation_strike WHERE user_id=?",
                    Integer.class,c.subject())).isZero();
            verify(f.audit, times(1)).recordConfirmation(any(), any());
            f.enabled.set(false);
            UUID appealId = f.tx.execute(s -> f.appeal.file(principal(c.subject(), Role.USER),
                    issued.decisionId(), "Synthetic appeal", "OTHER")).appealId();
            code(ErrorCode.FORBIDDEN, () -> f.tx.executeWithoutResult(s -> f.appeal.decide(f.second,
                    appealId, "OVERTURNED", "Synthetic correction")));
            var independent = principal(UUID.randomUUID(), Role.TRUST_SAFETY_ADMIN);
            assertThat(f.tx.execute(s -> f.appeal.decide(independent, appealId, "OVERTURNED", "Synthetic correction")).originalReversed())
                    .isTrue();
            assertThat(f.quarantined(c)).isFalse();
            assertThat(f.jdbc.queryForObject("SELECT end_reason FROM communities_quarantine_receipt WHERE decision_id=?",
                    String.class,issued.decisionId())).isEqualTo("REVERSED");
            code(ErrorCode.CONFLICT, () -> f.confirm(f.second, issued.decisionId()));
        }
    }

    @Test void auditFailureRollsBackConfirmationReceiptAndOwnerNotice() {
        try (var f = new Fixture()) {
            Claimed c = f.claim("COMMUNITY");
            var issued = f.decide(c, f.reviewer, 604800, 0);
            doThrow(new IllegalStateException("Synthetic unavailable audit")).when(f.audit).recordConfirmation(any(), any());
            assertThatThrownBy(() -> f.confirm(f.second, issued.decisionId())).isInstanceOf(IllegalStateException.class);
            assertThat(f.quarantined(c)).isFalse();
            f.assertNoEffects(c);
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM communities_quarantine_receipt WHERE decision_id=?",
                    Integer.class, issued.decisionId())).isZero();
            assertThat(f.jdbc.queryForObject("SELECT confirmed_at IS NULL FROM moderation_decision WHERE id=?",
                    Boolean.class, issued.decisionId())).isTrue();
            doNothing().when(f.audit).recordConfirmation(any(), any());
            f.confirm(f.second, issued.decisionId());
            assertThat(f.quarantined(c)).isTrue();
            assertThat(f.notices(c)).isOne();
            assertThat(f.outbox(c)).isOne();
            assertThat(f.jdbc.queryForObject("SELECT expires_at FROM communities_quarantine_receipt WHERE decision_id=?",
                    java.sql.Timestamp.class, issued.decisionId()).toInstant()).isEqualTo(NOW.plusSeconds(604800));
        }
    }

    @Test void stalePrincipalCannotIssueOrConfirmAfterCurrentGrantRevocationOrExpiry() {
        try (var f = new Fixture()) {
            Claimed c = f.claim("COMMUNITY");
            f.revoke(f.reviewer);
            code(ErrorCode.FORBIDDEN, () -> f.decide(c, f.reviewer, 86400, 0));
            assertThat(f.decisionCount(c)).isZero();
            f.grant(f.reviewer, NOW);
            code(ErrorCode.FORBIDDEN, () -> f.decide(c, f.reviewer, 86400, 0));
            f.revoke(f.reviewer);
            f.grant(f.reviewer, null);
            var issued = f.decide(c, f.reviewer, 86400, 0);
            f.revoke(f.second);
            assertThat(f.tx.<List<DecisionService.Pending>>execute(s -> f.service.awaitingConfirmation(f.second, 100)))
                    .extracting(DecisionService.Pending::decisionId).doesNotContain(issued.decisionId());
            code(ErrorCode.FORBIDDEN, () -> f.confirm(f.second, issued.decisionId()));
            f.grant(f.second, null);
            f.revoke(f.reviewer);
            code(ErrorCode.FORBIDDEN, () -> f.confirm(f.second, issued.decisionId()));
            f.grant(f.reviewer, null);
            f.jdbc.update("UPDATE identity_user SET state='SUSPENDED' WHERE id=?", f.second.userId());
            code(ErrorCode.FORBIDDEN, () -> f.confirm(f.second, issued.decisionId()));
            f.jdbc.update("UPDATE identity_user SET state='ACTIVE' WHERE id=?", f.second.userId());
            f.assertNoEffects(c);
            f.confirm(f.second, issued.decisionId());
            assertThat(f.quarantined(c)).isTrue();
            assertThat(f.outbox(c)).isOne();
        }
    }

    @Test void currentGrantRevocationAndConfirmationSerializeBothOrderings() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            Claimed first = f.claim("COMMUNITY");
            var issued = f.decide(first, f.reviewer, 86400, 0);
            var applied = new CountDownLatch(1);
            var commit = new CountDownLatch(1);
            doAnswer(call -> { applied.countDown(); await(commit); return null; })
                    .when(f.audit).recordConfirmation(any(), any());
            var confirming = pool.submit(() -> f.confirm(f.second, issued.decisionId()));
            try {
                assertThat(applied.await(20, TimeUnit.SECONDS)).isTrue();
                var revoking = pool.submit(() -> f.revoke(f.reviewer));
                assertThatThrownBy(() -> revoking.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                commit.countDown();
                confirming.get(30, TimeUnit.SECONDS);
                revoking.get(30, TimeUnit.SECONDS);
                assertThat(f.quarantined(first)).isTrue();
                assertThat(f.outbox(first)).isOne();
            } finally {
                commit.countDown();
            }
            f.grant(f.reviewer, null);
            Claimed second = f.claim("COMMUNITY");
            var next = f.decide(second, f.reviewer, 86400, 0);
            var revoked = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var revokingFirst = pool.submit(() -> f.tx.executeWithoutResult(status -> {
                f.revoke(f.reviewer); revoked.countDown(); await(release);
            }));
            try {
                assertThat(revoked.await(20, TimeUnit.SECONDS)).isTrue();
                var later = pool.submit(() -> f.confirm(f.second, next.decisionId()));
                assertThatThrownBy(() -> later.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                revokingFirst.get(30, TimeUnit.SECONDS);
                assertThatThrownBy(() -> later.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class, failure -> assertThat(failure.code()).isEqualTo(ErrorCode.FORBIDDEN)));
                assertThat(f.quarantined(second)).isFalse();
                f.assertNoEffects(second);
            } finally {
                release.countDown();
            }
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20, TimeUnit.SECONDS)) throw new AssertionError("Synthetic fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    @Test void legacyDecisionRemainsUnsupportedAndOtherRoleNeverReceivesGrant() {
        try (var f = new Fixture()) {
            for (Role role : Role.values()) {
                assertThat(RolePermissions.forRole(role).contains(Permission.COMMUNITIES_COMMUNITY_QUARANTINE_ANY))
                        .as("%s", role).isEqualTo(role == Role.TRUST_SAFETY_ADMIN);
            }
            Claimed c = f.claim("COMMUNITY");
            var old = f.legacy(c, "COMMUNITY_QUARANTINE");
            f.tx.executeWithoutResult(s -> {
                f.decisions.save(old);
                f.cases.findByIdForUpdate(c.id()).orElseThrow().markDecided(NOW);
            });
            assertThat(f.tx.<List<DecisionService.Pending>>execute(s -> f.service.awaitingConfirmation(f.second, 100))).extracting(DecisionService.Pending::decisionId)
                    .doesNotContain(old.getId());
            code(ErrorCode.NOT_IMPLEMENTED, () -> f.confirm(f.second, old.getId()));
            f.assertDecisionFlags(c, old.getId(), false, false, true);
            assertThat(f.quarantined(c)).isFalse();
            f.assertNoEffects(c);
            // Even a legacy row with an old signature remains explicitly unsupported/unapplied.
            Claimed historical = f.claim("COMMUNITY");
            var signedLegacy = f.legacy(historical,"COMMUNITY_QUARANTINE");
            signedLegacy.confirm(f.second.userId(),NOW);
            f.tx.executeWithoutResult(s -> {
                f.decisions.save(signedLegacy);
                f.cases.findByIdForUpdate(historical.id()).orElseThrow().markDecided(NOW);
            });
            f.assertDecisionFlags(historical,signedLegacy.getId(),false,true,true);
            f.assertNoEffects(historical);
        }
    }

    @Test void incompletePreNoticeMarkerCannotBeConfirmedOrInventOwnerText() {
        try (var f = new Fixture()) {
            Claimed c = f.claim("COMMUNITY");
            var pending = new DecisionEntity(UUID.randomUUID(), c.id(), f.reviewer.userId(),
                    DecisionEntity.Action.COMMUNITY_QUARANTINE,1,"synthetic.rule",PRIVATE_RATIONALE,
                    86400,0,c.subject(),null,NOW);
            f.tx.executeWithoutResult(s -> {
                f.decisions.saveAndFlush(pending);
                f.cases.findByIdForUpdate(c.id()).orElseThrow().markDecided(NOW);
            });
            // Synthetic historical V1089 marker from before recipient-facing notice was introduced.
            f.jdbc.update("UPDATE moderation_decision SET community_enforcement_version=1 WHERE id=?",pending.getId());
            assertThat(f.tx.<List<DecisionService.Pending>>execute(s -> f.service.awaitingConfirmation(f.second,100)))
                    .filteredOn(row -> row.decisionId().equals(pending.getId())).singleElement().satisfies(row -> {
                        assertThat(row.ownerExplanation()).isNull();
                        assertThat(row.ownerRemediation()).isNull();
                    });
            code(ErrorCode.VALIDATION_FAILED, () -> f.confirm(f.second,pending.getId()));
            f.assertNoEffects(c);
            assertThat(f.quarantined(c)).isFalse();
        }
    }

    @Test void urgentStaffContainerCasesPersistWithoutFalseContainment() {
        try (var f = new Fixture()) {
            for (String type : List.of("COMMUNITY","PAGE")) {
                Claimed c = f.openUrgentContainer(type);
                assertThat(f.jdbc.queryForObject("SELECT queue_name FROM moderation_case WHERE id=?",
                        String.class,c.id())).isEqualTo("SEV_CRITICAL");
                assertThat(f.jdbc.queryForObject("SELECT count(*) FROM moderation_safety_label WHERE case_id=?",
                        Integer.class,c.id())).isZero();
                assertThat(f.notices(c)).isZero();
            }
        }
    }

    private static void code(ErrorCode expected, Runnable operation) {
        assertThatThrownBy(operation::run).isInstanceOfSatisfying(NexoraException.class,
                error -> assertThat(error.code()).isEqualTo(expected));
    }

    private static NexoraPrincipal principal(UUID id, Role role) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(role), RolePermissions.forRole(role),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd", "totp"), null, null, "en", "IN");
    }

    private record Claimed(UUID id, UUID target, UUID subject, UUID lock) {}

    private static final class Capture implements com.nexora.platform.account.AccountExport.Sink {
        final Map<String,List<Map<String,Object>>> rows = new LinkedHashMap<>();
        @Override public com.nexora.platform.account.AccountExport.Dataset dataset(String name,String title,String description) {
            List<Map<String,Object>> list = new ArrayList<>();
            rows.put(name,list);
            return new com.nexora.platform.account.AccountExport.Dataset() {
                @Override public void row(Map<String,?> row) { list.add(new LinkedHashMap<>(row)); }
                @Override public long rowCount() { return list.size(); }
            };
        }
        @Override public void omit(String what,String why) {}
    }

    private static final class Fixture implements AutoCloseable {
        final NexoraPrincipal reviewer = principal(UUID.randomUUID(), Role.TRUST_SAFETY_ADMIN),
                second = principal(UUID.randomUUID(), Role.TRUST_SAFETY_ADMIN);
        final AtomicBoolean enabled = new AtomicBoolean(true);
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final AppealService appeal;
        final CaseService caseReader;
        final ModerationBrowseService browse;
        final StaffCaseService staffCases;
        final StaffTargetResolver staffTargets = mock(StaffTargetResolver.class);
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CaseRepository cases;
        final DecisionRepository decisions;
        final EnforcementService enforcement;
        final DecisionService service;
        final DecisionService.ModerationAuditPort audit = mock(DecisionService.ModerationAuditPort.class);
        final List<Claimed> fixtures = new ArrayList<>();

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            staff(reviewer);
            staff(second);
            var cfg = new Configuration().addAnnotatedClass(CaseEntity.class).addAnnotatedClass(DecisionEntity.class)
                    .addAnnotatedClass(AppealEntity.class).addAnnotatedClass(ReportEntity.class)
                    .addAnnotatedClass(StrikeEntity.class).addAnnotatedClass(RestrictionEntity.class)
                    .addAnnotatedClass(EnforcementEntity.class).addAnnotatedClass(SafetyLabelEntity.class)
                    .addAnnotatedClass(ReachLimitEntity.class).addAnnotatedClass(OutboxEvent.class)
                    .addAnnotatedClass(CommunityEntity.class).addAnnotatedClass(MembershipEntity.class)
                    .addAnnotatedClass(BanEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            cases = factory.getRepository(CaseRepository.class);
            decisions = factory.getRepository(DecisionRepository.class);
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            communities = factory.getRepository(CommunityRepository.class);
            memberships = factory.getRepository(MembershipRepository.class);
            var communityAccess = new CommunityAccessImpl(communities, memberships,
                    factory.getRepository(BanRepository.class), clock);
            var events = new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(), clock);
            enforcement = new EnforcementService(factory.getRepository(SafetyLabelRepository.class),
                    factory.getRepository(RestrictionRepository.class), factory.getRepository(StrikeRepository.class),
                    factory.getRepository(EnforcementRepository.class), events, clock,
                    factory.getRepository(ReachLimitRepository.class),
                    new StaticListableBeanFactory().getBeanProvider(SecuritySignals.class),
                    new CommunityQuarantineStore(jdbc), enabled::get, cases);
            service = new DecisionService(cases, decisions, enforcement, audit, clock, enabled::get, communityAccess, new com.nexora.identity.domain.CurrentRoleAuthorityService(jdbc, clock));
            appeal = new AppealService(factory.getRepository(AppealRepository.class), decisions, cases, enforcement, audit, clock);
            var store = new ModerationQueryStore(jdbc);
            var optOuts = mock(CaseService.WellbeingOptOutRepositoryPort.class);
            when(optOuts.activeCategoriesFor(any(),any())).thenReturn(Set.of());
            var accounts = mock(com.nexora.identity.api.AccountDirectory.class);
            when(accounts.findById(any())).thenReturn(Optional.empty());
            var auditRecorder = mock(com.nexora.platform.security.audit.AuditRecorder.class);
            var labels = factory.getRepository(SafetyLabelRepository.class);
            caseReader = new CaseService(cases, factory.getRepository(ReportRepository.class), decisions,
                    factory.getRepository(StrikeRepository.class), optOuts, accounts, store, auditRecorder, clock);
            browse = new ModerationBrowseService(store,cases,caseReader,labels,staffTargets,auditRecorder,
                    new com.nexora.platform.pagination.SignedCursor(com.nexora.testing.PropertiesFixture.defaults(),clock),clock);
            var policies = mock(PolicyCatalogue.class);
            when(policies.inForce()).thenReturn(new PolicyCatalogue.Policy(1,Instant.EPOCH,null,
                    Map.of(ReportReason.CHILD_SAFETY,new PolicyCatalogue.ReasonPolicy(ReportReason.CHILD_SAFETY,
                            5,Duration.ofMinutes(15),null,"IMMEDIATE")),Map.of("severityNorm",40)));
            var standing = mock(AccountStandingService.class);
            when(standing.standingOf(any())).thenReturn(com.nexora.moderation.api.AccountStanding.Standing.CLEAN);
            staffCases = new StaffCaseService(cases,caseReader,staffTargets,policies,new TriageScorer(),standing,accounts,
                    labels,store,auditRecorder,clock);
        }

        void staff(NexoraPrincipal actor) {
            String handle = "qf" + actor.userId().toString().replace("-", "").substring(0, 19);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                    VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW')
                    """, actor.userId(), handle, handle, "Synthetic fixture");
            grant(actor, null);
        }

        void grant(NexoraPrincipal actor, Instant expiry) {
            jdbc.update("""
                    INSERT INTO identity_user_role(id,user_id,role,granted_at,expires_at)
                    VALUES (?,?,'TRUST_SAFETY_ADMIN',?,?)
                    """, UUID.randomUUID(), actor.userId(), java.sql.Timestamp.from(NOW.minusSeconds(60)),
                    expiry == null ? null : java.sql.Timestamp.from(expiry));
        }

        void revoke(NexoraPrincipal actor) {
            jdbc.update("DELETE FROM identity_user_role WHERE user_id=? AND role='TRUST_SAFETY_ADMIN'", actor.userId());
        }

        void assertDecisionFlags(Claimed c, UUID decisionId, boolean confirmation, boolean confirmed, boolean legacy) {
            var prior = tx.execute(s -> caseReader.read(reviewer,c.id())).priorDecisions().stream()
                    .filter(row -> row.decisionId().equals(decisionId)).findFirst().orElseThrow();
            assertThat(prior.requiresConfirmation()).isEqualTo(confirmation);
            assertThat(prior.confirmed()).isEqualTo(confirmed);
            assertThat(prior.legacyUnsupportedQuarantine()).isEqualTo(legacy);
            var listed = tx.execute(s -> browse.decisions(reviewer,"COMMUNITY_QUARANTINE",null,c.subject(),
                    null,null,null,20)).items().stream().filter(row -> row.decisionId().equals(decisionId)).findFirst().orElseThrow();
            assertThat(listed.requiresConfirmation()).isEqualTo(confirmation);
            assertThat(listed.confirmed()).isEqualTo(confirmed);
            assertThat(listed.legacyUnsupportedQuarantine()).isEqualTo(legacy);
        }

        Claimed openUrgentContainer(String type) {
            UUID target = UUID.randomUUID(), subject = UUID.randomUUID();
            when(staffTargets.resolve(type,target)).thenReturn(Optional.of(new StaffTargetResolver.Resolved(
                    type,target,subject,"Synthetic shell",List.of())));
            var opened = tx.execute(s -> staffCases.open(reviewer,new StaffCaseService.Command(type,target,
                    "CHILD_SAFETY","Synthetic case fixture",null)));
            assertThat(opened.created()).isTrue();
            assertThat(opened.contained()).isFalse();
            Claimed c = new Claimed(opened.caseId(),target,subject,null);
            fixtures.add(c);
            return c;
        }

        Capture export(UUID userId) {
            var capture = new Capture();
            var exporter = new com.nexora.platform.persistence.TableExporter(jdbc);
            var participant = new ModerationAccountExport(exporter);
            participant.disclosedColumns().forEach(exporter::assertColumnsExist);
            tx.executeWithoutResult(s -> participant.export(userId,capture));
            return capture;
        }

        Claimed claim(String type) {
            UUID id = UUID.randomUUID(), target = UUID.randomUUID(), subject = UUID.randomUUID();
            var claimed = tx.execute(s -> {
                communities.saveAndFlush(CommunityEntity.create(target, "fixture-" + target, "Fixture", null,
                        CommunityVisibility.PUBLIC, null, subject, false, false, true, NOW));
                memberships.save(MembershipEntity.owner(target, subject, NOW));
                var c = CaseEntity.open(id, ReportReason.SPAM,
                        new PolicyCatalogue.ReasonPolicy(ReportReason.SPAM, 2, Duration.ofHours(4), null, null),
                        CaseEntity.SourceType.STAFF_RAISED, subject, type, target, "MODERATOR", 1, NOW);
                UUID lock = c.claim(reviewer.userId(), NOW);
                cases.save(c);
                return new Claimed(id, target, subject, lock);
            });
            fixtures.add(claimed);
            return claimed;
        }

        DecisionEntity legacy(Claimed c, String action) {
            return new DecisionEntity(UUID.randomUUID(), c.id(), reviewer.userId(),
                    DecisionEntity.Action.valueOf(action), 1, "synthetic.rule", "Synthetic legacy",
                    null, 0, c.subject(), null, NOW.minusSeconds(1));
        }

        DecisionService.Outcome decide(Claimed c, NexoraPrincipal actor, int duration, int strikes) {
            return tx.execute(s -> service.decide(actor, c.id(), new DecisionService.Command(
                    "COMMUNITY_QUARANTINE", c.lock(), "synthetic.rule", PRIVATE_RATIONALE, duration, strikes, null,
                    " " + OWNER_EXPLANATION + " ", OWNER_REMEDIATION)));
        }

        void confirm(NexoraPrincipal actor, UUID decisionId) {
            tx.executeWithoutResult(s -> service.confirm(actor, decisionId));
        }

        boolean quarantined(Claimed c) {
            return Boolean.TRUE.equals(jdbc.queryForObject("SELECT quarantined_at IS NOT NULL FROM communities_community WHERE id=?",
                    Boolean.class, c.target()));
        }

        String caseState(Claimed c) {
            return jdbc.queryForObject("SELECT status FROM moderation_case WHERE id=?", String.class, c.id());
        }

        int decisionCount(Claimed c) {
            return jdbc.queryForObject("SELECT count(*) FROM moderation_decision WHERE case_id=?", Integer.class, c.id());
        }

        int notices(Claimed c) {
            return jdbc.queryForObject("SELECT count(*) FROM moderation_enforcement WHERE user_id=?",
                    Integer.class, c.subject());
        }

        int outbox(Claimed c) {
            return jdbc.queryForObject("""
                    SELECT count(*) FROM platform_outbox_event
                     WHERE aggregate_id=? AND event_type='moderation.EnforcementApplied'
                    """, Integer.class, c.subject());
        }

        void assertNoEffects(Claimed c) {
            assertThat(notices(c)).isZero();
            assertThat(outbox(c)).isZero();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM moderation_strike WHERE user_id=?",
                    Integer.class, c.subject())).isZero();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM moderation_restriction WHERE user_id=?",
                    Integer.class, c.subject())).isZero();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM moderation_safety_label WHERE case_id=?",
                    Integer.class, c.id())).isZero();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM moderation_reach_limit WHERE case_id=?",
                    Integer.class, c.id())).isZero();
        }

        @Override public void close() {
            for (var c : fixtures) {
                jdbc.update("DELETE FROM platform_outbox_event WHERE aggregate_id=?", c.subject());
                jdbc.update("DELETE FROM moderation_strike WHERE user_id=?", c.subject());
                jdbc.update("DELETE FROM moderation_restriction WHERE user_id=?", c.subject());
                jdbc.update("DELETE FROM moderation_enforcement WHERE user_id=?", c.subject());
                jdbc.update("DELETE FROM moderation_safety_label WHERE case_id=?", c.id());
                jdbc.update("DELETE FROM moderation_reach_limit WHERE case_id=?", c.id());
                jdbc.update("DELETE FROM moderation_case WHERE id=?", c.id());
                jdbc.update("DELETE FROM communities_community WHERE id=? AND owner_id=?", c.target(), c.subject());
            }
            jdbc.update("DELETE FROM identity_user WHERE id IN (?,?)", reviewer.userId(), second.userId());
            emf.close();
        }
    }
}
