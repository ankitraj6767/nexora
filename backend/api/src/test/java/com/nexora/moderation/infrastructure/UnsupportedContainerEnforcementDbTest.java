package com.nexora.moderation.infrastructure;

import com.nexora.moderation.api.ContentSafety;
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
class UnsupportedContainerEnforcementDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void unsupportedContainerActionsLeaveClaimAndEveryEffectJournalUnchanged() {
        try (var f = new Fixture()) {
            var page = f.claim("PAGE");
            var community = f.claim("COMMUNITY");
            var post = f.claim("POST");
            for (var c : List.of(page, community)) {
                for (var action : List.of("CONTENT_LABEL_SENSITIVE", "CONTENT_LABEL_AGE_RESTRICTED",
                        "CONTENT_REMOVAL", "GEO_RESTRICTION")) {
                    refused(() -> f.decide(c, action));
                }
            }
            refused(() -> f.decide(page, "CONTENT_REACH_LIMIT"));
            for (var c : List.of(page, community, post)) {
                for (var action : List.of("COMMUNITY_QUARANTINE", "COMMUNITY_REMOVAL")) {
                    refused(() -> f.decide(c, action));
                }
                assertThat(f.caseState(c)).isEqualTo("IN_REVIEW");
                assertThat(f.jdbc.queryForObject("SELECT lock_token FROM moderation_case WHERE id=?",
                        UUID.class, c.id())).isEqualTo(c.lock());
                f.assertNoEffects(c);
                assertThat(f.decisionCount(c)).isZero();
            }
            // Enforcement itself is independently defensive if an old decision reached the apply port.
            refused(() -> f.tx.execute(s -> f.enforcement.apply(
                    f.legacy(page, "CONTENT_REMOVAL"), ReportReason.SPAM, f.cases.findById(page.id()).orElseThrow())));
            verifyNoInteractions(f.audit);
        }
    }

    @Test void staleCommunityDecisionCannotProduceConfirmedReceiptOrNotice() {
        try (var f = new Fixture()) {
            for (var action : List.of("COMMUNITY_QUARANTINE", "COMMUNITY_REMOVAL")) {
                var c = f.claim("COMMUNITY");
                var old = f.legacy(c, action);
                f.tx.executeWithoutResult(s -> {
                    f.decisions.save(old);
                    f.cases.findByIdForUpdate(c.id()).orElseThrow().markDecided(NOW);
                });
                refused(() -> f.tx.executeWithoutResult(s -> f.service.confirm(f.second, old.getId())));
                assertThat(f.decisionCount(c)).isOne();
                assertThat(f.jdbc.queryForObject("SELECT confirmed_at IS NULL FROM moderation_decision WHERE id=?",
                        Boolean.class, old.getId())).isTrue();
                f.assertNoEffects(c);
            }
            verifyNoInteractions(f.audit);
        }
    }

    @Test void existingPostRemovalCommunityReachLimitAndAccountWarningStillApply() {
        try (var f = new Fixture()) {
            var post = f.claim("POST");
            var reach = f.claim("COMMUNITY");
            var account = f.claim("PAGE");
            var removed = f.decide(post, "CONTENT_REMOVAL");
            assertThat(removed.labelsApplied()).containsExactly("REMOVED");
            assertThat(removed.strikeIssued()).isTrue();
            assertThat(f.tx.execute(s -> f.enforcement.labelFor(ContentSafety.ContentType.POST, post.target()))
                    .orElseThrow().hidesContent()).isTrue();
            assertThat(f.decide(reach, "CONTENT_REACH_LIMIT").labelsApplied()).containsExactly("REACH_LIMIT");
            assertThat(f.tx.<Set<UUID>>execute(s -> f.enforcement.limitedAmong(ContentSafety.ContentType.COMMUNITY,
                    List.of(reach.target())))).containsExactly(reach.target());
            assertThat(f.decide(account, "WARNING").strikeIssued()).isTrue();
            for (var c : List.of(post, reach, account)) {
                assertThat(f.caseState(c)).isEqualTo("DECIDED");
                assertThat(f.decisionCount(c)).isOne();
                assertThat(f.notices(c)).isOne();
                assertThat(f.outbox(c)).isOne();
            }
            verify(f.audit, times(3)).recordDecision(any(), any(), any());
            verify(f.audit, never()).recordConfirmation(any(), any());
        }
    }

    private static void refused(Runnable operation) {
        assertThatThrownBy(operation::run).isInstanceOfSatisfying(NexoraException.class,
                error -> assertThat(error.code()).isEqualTo(ErrorCode.NOT_IMPLEMENTED));
    }

    private static NexoraPrincipal senior() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(Role.SENIOR_MODERATOR),
                Set.of(Permission.MODERATION_CONTENT_REMOVE, Permission.MODERATION_DECISION_CREATE_SEVERE,
                        Permission.MODERATION_USER_BAN, Permission.MODERATION_USER_SUSPEND),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd", "totp"), null, null, "en", "IN");
    }

    private record Claimed(UUID id, UUID target, UUID subject, UUID lock) {}

    private static final class Fixture implements AutoCloseable {
        final NexoraPrincipal reviewer = senior(), second = senior();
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
                    .addAnnotatedClass(ReachLimitEntity.class).addAnnotatedClass(OutboxEvent.class);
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
            var events = new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(), clock);
            enforcement = new EnforcementService(factory.getRepository(SafetyLabelRepository.class),
                    factory.getRepository(RestrictionRepository.class), factory.getRepository(StrikeRepository.class),
                    factory.getRepository(EnforcementRepository.class), events, clock,
                    factory.getRepository(ReachLimitRepository.class),
                    new StaticListableBeanFactory().getBeanProvider(SecuritySignals.class),
                    org.mockito.Mockito.mock(com.nexora.communities.api.CommunityQuarantine.class), () -> false, cases);
            var currentRoles = mock(com.nexora.identity.api.CurrentRoleAuthority.class);
            when(currentRoles.lockCurrentRole(any(), any())).thenReturn(true);
            when(currentRoles.hasCurrentRole(any(), any())).thenReturn(true);
            service = new DecisionService(cases, decisions, enforcement, audit, clock, () -> false,
                    mock(com.nexora.communities.api.CommunityAccess.class), currentRoles, new WellbeingOptOutStore(jdbc));
        }

        Claimed claim(String type) {
            UUID id = UUID.randomUUID(), target = UUID.randomUUID(), subject = UUID.randomUUID();
            var claimed = tx.execute(s -> {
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

        DecisionService.Outcome decide(Claimed c, String action) {
            return tx.execute(s -> service.decide(reviewer, c.id(), new DecisionService.Command(
                    action, c.lock(), "synthetic.rule", "Synthetic decision", null, null, null)));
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
            }
            emf.close();
        }
    }
}
