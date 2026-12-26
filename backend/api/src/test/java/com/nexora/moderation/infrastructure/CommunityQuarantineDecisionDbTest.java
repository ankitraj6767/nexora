package com.nexora.moderation.infrastructure;

import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.domain.CommunityAccessImpl;
import com.nexora.communities.domain.CommunityEntity;
import com.nexora.communities.domain.MembershipEntity;
import com.nexora.communities.domain.BanEntity;
import com.nexora.communities.infrastructure.*;
import com.nexora.identity.api.RolePermissions;
import java.util.concurrent.atomic.AtomicBoolean;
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
            assertThat(f.decisionCount(c)).isZero();
            f.assertNoEffects(c);
            var issued = f.decide(c, f.reviewer, 86400, 0);
            assertThat(issued.awaitingConfirmation()).isTrue();
            assertThat(f.tx.<List<DecisionService.Pending>>execute(s -> f.service.awaitingConfirmation(f.second, 10))).extracting(DecisionService.Pending::decisionId)
                    .contains(issued.decisionId());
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
            assertThat(f.quarantined(c)).isTrue();
            assertThat(f.notices(c)).isOne();
            assertThat(f.outbox(c)).isOne();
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
            assertThat(f.quarantined(c)).isFalse();
            f.assertNoEffects(c);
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

    private static final class Fixture implements AutoCloseable {
        final NexoraPrincipal reviewer = principal(UUID.randomUUID(), Role.TRUST_SAFETY_ADMIN),
                second = principal(UUID.randomUUID(), Role.TRUST_SAFETY_ADMIN);
        final AtomicBoolean enabled = new AtomicBoolean(true);
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final AppealService appeal;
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
            service = new DecisionService(cases, decisions, enforcement, audit, clock, enabled::get, communityAccess);
            appeal = new AppealService(factory.getRepository(AppealRepository.class), decisions, cases, enforcement, audit, clock);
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
                    "COMMUNITY_QUARANTINE", c.lock(), "synthetic.rule", "Synthetic decision", duration, strikes, null)));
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
            emf.close();
        }
    }
}
