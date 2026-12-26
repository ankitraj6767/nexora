package com.nexora.moderation.infrastructure;

import com.nexora.comments.api.CommentAccess;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.domain.*;
import com.nexora.communities.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.messaging.api.MessageAccess;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.domain.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.RiskScores;
import com.nexora.posts.api.PostAccess;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.shortvideo.api.ShortVideoAccess;
import com.nexora.stories.api.StoryAccess;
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
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Synthetic real community shell/owner authority, report journal/case/transactional outbox. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityReportDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void visibleShellOnlyAndActiveOwnerProof() {
        try (var f = new Fixture()) {
            UUID open = f.community(CommunityVisibility.PUBLIC), restricted = f.community(CommunityVisibility.RESTRICTED);
            UUID closed = f.community(CommunityVisibility.PRIVATE), missing = UUID.randomUUID();
            UUID deleted = f.community(CommunityVisibility.PUBLIC), noOwner = f.community(CommunityVisibility.PUBLIC);
            f.jdbc.update("UPDATE communities_community SET deleted_at=? WHERE id=?", java.sql.Timestamp.from(NOW), deleted);
            f.jdbc.update("DELETE FROM communities_membership WHERE community_id=? AND user_id=?", noOwner, f.owner);
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, closed, "SPAM"));
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, missing, "SPAM"));
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, deleted, "SPAM"));
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, noOwner, "SPAM"));
            code(ErrorCode.VALIDATION_FAILED, () -> f.file(principal(f.owner), open, "SPAM"));
            assertThat(f.journal(closed)).isZero();
            assertThat(f.journal(deleted)).isZero();
            assertThat(f.journal(noOwner)).isZero();
            f.member(closed, f.first.userId());
            assertThat(f.file(f.first, closed, "SPAM").reportId()).isNotNull();
            assertThat(f.file(f.first, restricted, "SPAM").reportId()).isNotNull();
            assertThat(f.file(f.first, open, "SPAM").reportId()).isNotNull();
            assertThat(f.journal(open)).isOne();
            assertThat(f.outbox(open)).isOne();
        }
    }

    @Test void concurrentCanonicalIntakeDeduplicatesAndKeepsOutboxPrivate() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community(CommunityVisibility.PUBLIC);
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var first = pool.submit(() -> f.tx.execute(s -> {
                var receipt = f.service.file(f.first, f.command(c, "SPAM"));
                held.countDown(); await(release); return receipt;
            }));
            try {
                assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                var second = pool.submit(() -> f.file(f.second, c, "SPAM"));
                assertThatThrownBy(() -> second.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                var a = first.get(30, TimeUnit.SECONDS);
                var b = second.get(30, TimeUnit.SECONDS);
                assertThat(a.caseId()).isEqualTo(b.caseId());
                assertThat(a.reportId()).isNotEqualTo(b.reportId());
                assertThat(f.journal(c)).isEqualTo(2);
                assertThat(f.cases(c)).isOne();
                code(ErrorCode.ALREADY_REPORTED, () -> f.file(f.first, c, "SPAM"));
                assertThat(f.outbox(c)).isEqualTo(2);
                assertThat(f.jdbc.queryForList("SELECT target_type FROM moderation_report WHERE target_id=?",
                        String.class, c)).containsOnly("COMMUNITY");
                assertThat(f.jdbc.queryForList("SELECT subject_user_id FROM moderation_case WHERE target_id=?",
                        UUID.class, c)).containsExactly(f.owner);
                assertThat(f.jdbc.queryForObject("""
                        SELECT count(*) FROM platform_outbox_event WHERE event_type='moderation.ReportCreated'
                         AND payload->>'targetId'=? AND actor_id IS NULL AND payload->>'targetType'='COMMUNITY'
                         AND NOT jsonb_exists(payload, 'reporterId') AND NOT jsonb_exists(payload, 'detail')
                        """, Integer.class, c.toString())).isEqualTo(2);
            } finally { release.countDown(); }
        }
    }

    @Test void transferredExistingCaseCannotBeRetargetedOrJoined() {
        try (var f = new Fixture()) {
            UUID c = f.community(CommunityVisibility.PUBLIC);
            var original = f.file(f.first, c, "SPAM");
            UUID heir = UUID.randomUUID();
            f.member(c, heir);
            f.transferFixture(c, heir);
            code(ErrorCode.CONFLICT, () -> f.file(f.second, c, "SPAM"));
            assertThat(f.journal(c)).isOne();
            assertThat(f.cases(c)).isOne();
            assertThat(f.outbox(c)).isOne();
            assertThat(f.jdbc.queryForObject("SELECT subject_user_id FROM moderation_case WHERE id=?",
                    UUID.class, original.caseId())).isEqualTo(f.owner);
        }
    }

    @Test void currentOwnershipTransferAfterInitialResolutionHasNoReceipt() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community(CommunityVisibility.PUBLIC), heir = UUID.randomUUID();
            f.member(c, heir);
            var read = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                Object result = call.callRealMethod();
                read.countDown(); await(release); return result;
            }).when(f.access).reportableShellOwner(c, f.first.userId());
            var stale = pool.submit(() -> f.file(f.first, c, "SPAM"));
            try {
                assertThat(read.await(20, TimeUnit.SECONDS)).isTrue();
                f.transferFixture(c, heir);
                release.countDown();
                assertThatThrownBy(() -> stale.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class, n -> assertThat(n.code()).isEqualTo(ErrorCode.CONFLICT)));
                assertThat(f.journal(c)).isZero();
                assertThat(f.cases(c)).isZero();
                assertThat(f.outbox(c)).isZero();
            } finally { release.countDown(); }
        }
    }

    @Test void privateMembershipLossAfterReadStillReturnsNotFound() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community(CommunityVisibility.PRIVATE);
            f.member(c, f.first.userId());
            var read = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                Object result = call.callRealMethod();
                read.countDown(); await(release); return result;
            }).when(f.access).reportableShellOwner(c, f.first.userId());
            var stale = pool.submit(() -> f.file(f.first, c, "SPAM"));
            try {
                assertThat(read.await(20, TimeUnit.SECONDS)).isTrue();
                f.jdbc.update("UPDATE communities_membership SET status='LEFT' WHERE community_id=? AND user_id=?",
                        c, f.first.userId());
                release.countDown();
                assertThatThrownBy(() -> stale.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class, n -> assertThat(n.code()).isEqualTo(ErrorCode.NOT_FOUND)));
                assertThat(f.journal(c)).isZero();
                assertThat(f.cases(c)).isZero();
                assertThat(f.outbox(c)).isZero();
            } finally { release.countDown(); }
        }
    }

    @Test void visibleQuarantinedShellUrgentCaseDoesNotClaimContainmentOrApplyLabel() {
        try (var f = new Fixture()) {
            UUID c = f.community(CommunityVisibility.PUBLIC);
            f.jdbc.update("UPDATE communities_community SET quarantined_at=?, quarantine_case_id=? WHERE id=?",
                    java.sql.Timestamp.from(NOW), UUID.randomUUID(), c);
            var receipt = f.file(f.first, c, "CHILD_SAFETY");
            assertThat(receipt.escalated()).isTrue();
            assertThat(receipt.contentLimited()).isFalse();
            assertThat(f.outbox(c)).isOne();
            assertThat(f.journal(c)).isOne();
            verifyNoInteractions(f.labels);
        }
    }

    private static void code(ErrorCode expected, Runnable operation) {
        assertThatThrownBy(operation::run).isInstanceOfSatisfying(NexoraException.class,
                e -> assertThat(e.code()).isEqualTo(expected));
    }

    private static void await(CountDownLatch gate) {
        try {
            if (!gate.await(20, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final NexoraPrincipal first = principal(UUID.randomUUID()), second = principal(UUID.randomUUID());
        final List<UUID> ids = new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final CommunityAccessImpl access;
        final ReportService service;
        final SafetyLabelRepository labels = mock(SafetyLabelRepository.class);

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(BanEntity.class)
                    .addAnnotatedClass(CaseEntity.class).addAnnotatedClass(ReportEntity.class)
                    .addAnnotatedClass(DecisionEntity.class).addAnnotatedClass(AppealEntity.class)
                    .addAnnotatedClass(OutboxEvent.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            communities = factory.getRepository(CommunityRepository.class);
            memberships = factory.getRepository(MembershipRepository.class);
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            access = spy(new CommunityAccessImpl(communities, memberships, factory.getRepository(BanRepository.class), clock));
            var cases = factory.getRepository(CaseRepository.class);
            var reports = factory.getRepository(ReportRepository.class);
            var events = new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(), clock);
            var accounts = mock(AccountDirectory.class);
            when(accounts.findById(any(UUID.class))).thenAnswer(call -> Optional.of(new AccountDirectory.Account(
                    call.getArgument(0), "fixture", "Fixture", NexoraPrincipal.AccountState.ACTIVE,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW", null, false, false)));
            var messages = mock(MessageAccess.class);
            var targets = new ReportableTargetResolver(mock(PostAccess.class), mock(CommentAccess.class),
                    mock(StoryAccess.class), mock(ShortVideoAccess.class), messages, accounts,
                    mock(PrivacyDecisionService.class), access);
            var policies = mock(PolicyCatalogue.class);
            var reasons = new EnumMap<ReportReason, PolicyCatalogue.ReasonPolicy>(ReportReason.class);
            for (ReportReason reason : ReportReason.values()) {
                reasons.put(reason, new PolicyCatalogue.ReasonPolicy(reason,
                        reason.isImmediateEscalation() ? 5 : 2, Duration.ofHours(4), null, null));
            }
            when(policies.inForce()).thenReturn(new PolicyCatalogue.Policy(1, Instant.EPOCH, null,
                    reasons, Map.of("severityNorm", 40)));
            service = new ReportService(reports, cases, labels, policies, mock(TriageScorer.class), targets,
                    messages, mock(RateLimiter.class), clock, mock(AccountStandingService.class),
                    new StaticListableBeanFactory().getBeanProvider(RiskScores.class), accounts, events);
        }

        UUID community(CommunityVisibility visibility) {
            UUID id = UUID.randomUUID();
            ids.add(id);
            tx.executeWithoutResult(s -> {
                communities.saveAndFlush(CommunityEntity.create(id, "fixture-" + id, "Fixture", null,
                        visibility, null, owner, false, false, true, NOW));
                memberships.save(MembershipEntity.owner(id, owner, NOW));
            });
            return id;
        }

        void member(UUID c, UUID user) {
            tx.executeWithoutResult(s -> memberships.save(MembershipEntity.member(c, user, NOW)));
        }

        void transferFixture(UUID c, UUID heir) {
            tx.executeWithoutResult(s -> {
                // Same deterministic order as the real transfer: synthetic update of just these fixture rows.
                java.util.stream.Stream.of(owner, heir).sorted()
                        .forEach(id -> memberships.lockCurrentMembership(c, id));
                communities.lockCurrentOwner(c).orElseThrow();
                jdbc.update("UPDATE communities_membership SET community_role='MODERATOR' WHERE community_id=? AND user_id=?", c, owner);
                jdbc.update("UPDATE communities_membership SET community_role='OWNER' WHERE community_id=? AND user_id=?", c, heir);
                jdbc.update("UPDATE communities_community SET owner_id=? WHERE id=?", heir, c);
            });
        }

        ReportService.Command command(UUID c, String reason) {
            return new ReportService.Command(reason, "COMMUNITY", c, "Synthetic fixture", false, "COMMUNITY");
        }

        ReportService.Receipt file(NexoraPrincipal actor, UUID c, String reason) {
            return tx.execute(s -> service.file(actor, command(c, reason)));
        }

        int journal(UUID c) {
            return jdbc.queryForObject("SELECT count(*) FROM moderation_report WHERE target_id=?", Integer.class, c);
        }

        int cases(UUID c) {
            return jdbc.queryForObject("SELECT count(*) FROM moderation_case WHERE target_id=?", Integer.class, c);
        }

        int outbox(UUID c) {
            return jdbc.queryForObject("""
                    SELECT count(*) FROM platform_outbox_event WHERE event_type='moderation.ReportCreated'
                        AND payload->>'targetId'=?
                    """, Integer.class, c.toString());
        }

        @Override public void close() {
            for (UUID id : ids) {
                jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'targetId'=?", id.toString());
                jdbc.update("DELETE FROM moderation_case WHERE target_id=?", id);
                jdbc.update("DELETE FROM communities_community WHERE id=?", id);
            }
            emf.close();
        }
    }
}
