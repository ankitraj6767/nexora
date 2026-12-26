package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.testing.PropertiesFixture;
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

import java.time.*;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual synthetic community membership/request/invite transactions and quarantine row races. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityQuarantineGrowthDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void activeQuarantineBlocksGrowthButNotExistingMemberReadsOrDeclinesAndExactExpiryRestores() {
        try (var f = new Fixture()) {
            UUID open = f.community(false), approval = f.community(true);
            UUID openJoiner = UUID.randomUUID(), applicant = UUID.randomUUID();
            UUID pendingApplicant = UUID.randomUUID(), invitee = UUID.randomUUID(), newInvitee = UUID.randomUUID();
            UUID request = f.pending(approval, pendingApplicant);
            UUID invite = f.pendingInvite(approval, invitee);
            UUID decline = f.pendingInvite(approval, UUID.randomUUID());
            UUID denied = f.pending(approval, UUID.randomUUID());
            UUID decliningActor = f.tx.execute(s -> f.invites.findById(decline).orElseThrow().getInviteeId());

            f.quarantine(open);
            f.quarantine(approval);
            code(ErrorCode.FORBIDDEN, () -> f.join(openJoiner, open));
            code(ErrorCode.FORBIDDEN, () -> f.join(applicant, approval));
            code(ErrorCode.FORBIDDEN, () -> f.approve(approval, request));
            code(ErrorCode.FORBIDDEN, () -> f.accept(invitee, invite));
            code(ErrorCode.FORBIDDEN, () -> f.sendInvite(approval, newInvitee));
            assertThat(f.members(open)).isOne();
            assertThat(f.members(approval)).isOne();
            assertThat(f.requestState(request)).isEqualTo("PENDING");
            assertThat(f.inviteState(invite)).isEqualTo("PENDING");
            assertThat(f.requests(approval, applicant)).isZero();
            assertThat(f.inviteRows(approval, newInvitee)).isZero();
            assertThat(f.growthEvents(open)).isZero();
            assertThat(f.growthEvents(approval)).isZero();

            // Quarantine is a halt on growth, not on existing members reading or refusing new participation.
            assertThat(f.tx.execute(s -> f.authority.resolve(f.ownerActor, approval)).canReadContent()).isTrue();
            f.tx.executeWithoutResult(s -> f.inviteService.decline(principal(decliningActor), decline));
            f.tx.executeWithoutResult(s -> f.joinService.deny(f.ownerActor, approval, denied, null));
            assertThat(f.inviteState(decline)).isEqualTo("DECLINED");
            assertThat(f.requestState(denied)).isEqualTo("DENIED");

            // No worker has run; current time alone opens eligible growth again.
            f.clock.now = NOW.plus(Duration.ofHours(24));
            assertThat(f.join(openJoiner, open).state()).isEqualTo("JOINED");
            assertThat(f.join(applicant, approval).state()).isEqualTo("REQUESTED");
            f.approve(approval, request);
            f.accept(invitee, invite);
            assertThat(f.sendInvite(approval, newInvitee)).isNotNull();
            assertThat(f.members(open)).isEqualTo(2);
            assertThat(f.members(approval)).isEqualTo(3);
            assertThat(f.requestState(request)).isEqualTo("APPROVED");
            assertThat(f.inviteState(invite)).isEqualTo("ACCEPTED");
            assertThat(f.growthEvents(open)).isOne();
            assertThat(f.growthEvents(approval)).isEqualTo(4);
            // The worker is independent of a flag and clears the exact expired receipt only after eligibility opened.
            f.tx.executeWithoutResult(s -> new CommunityQuarantineExpiryWorker(f.store, f.clock).expireDue());
            assertThat(f.jdbc.queryForObject("SELECT quarantine_decision_id IS NULL FROM communities_community WHERE id=?",
                    Boolean.class, open)).isTrue();
            assertThat(f.jdbc.queryForObject("""
                    SELECT count(*) FROM communities_quarantine_receipt
                     WHERE community_id IN (?,?) AND end_reason='EXPIRED'
                    """, Integer.class, open, approval)).isEqualTo(2);
        }
    }

    @Test void quarantineWinningAfterMembershipInsertRollsBackEntireGrowthAndPriorCommitIsNotRewritten() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID first = f.community(false), second = f.community(false);
            UUID joiner = UUID.randomUUID(), otherJoiner = UUID.randomUUID();
            var reached = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                reached.countDown(); await(release); return call.callRealMethod();
            }).when(f.authority).requireGrowthOpenForUpdate(first);
            var waiting = pool.submit(() -> f.join(joiner, first));
            try {
                assertThat(reached.await(20, TimeUnit.SECONDS)).isTrue();
                // The membership FK row has been flushed, but its growth commit has not happened.
                pool.submit(() -> f.quarantine(first)).get(30, TimeUnit.SECONDS);
                release.countDown();
                assertThatThrownBy(() -> waiting.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class, failure -> assertThat(failure.code()).isEqualTo(ErrorCode.FORBIDDEN)));
                assertThat(f.members(first)).isOne();
                assertThat(f.growthEvents(first)).isZero();
                assertThat(f.tx.<Optional<MembershipEntity>>execute(s -> f.memberships.findActive(first, joiner))).isEmpty();
            } finally {
                release.countDown();
            }

            // If growth held the current community lock first, quarantine must wait, then stop only new actions.
            var wrote = new CountDownLatch(1);
            var commit = new CountDownLatch(1);
            var joined = pool.submit(() -> f.tx.execute(s -> {
                var result = f.memberService.join(principal(otherJoiner), second, null);
                wrote.countDown(); await(commit); return result;
            }));
            try {
                assertThat(wrote.await(20, TimeUnit.SECONDS)).isTrue();
                var later = pool.submit(() -> f.quarantine(second));
                assertThatThrownBy(() -> later.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                commit.countDown();
                assertThat(joined.get(30, TimeUnit.SECONDS).state()).isEqualTo("JOINED");
                later.get(30, TimeUnit.SECONDS);
                assertThat(f.members(second)).isEqualTo(2);
                assertThat(f.growthEvents(second)).isOne();
                code(ErrorCode.FORBIDDEN, () -> f.join(UUID.randomUUID(), second));
            } finally {
                commit.countDown();
            }
        }
    }

    private static void code(ErrorCode expected, Runnable operation) {
        assertThatThrownBy(operation::run).isInstanceOfSatisfying(NexoraException.class,
                e -> assertThat(e.code()).isEqualTo(expected));
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class AdjustableClock extends Clock {
        volatile Instant now = NOW;
        @Override public Instant instant() { return now; }
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return Clock.fixed(now, zone); }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final NexoraPrincipal ownerActor = principal(owner);
        final List<UUID> ids = new ArrayList<>();
        final AdjustableClock clock = new AdjustableClock();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final JoinRequestRepository requests;
        final InviteRepository invites;
        final CommunityAuthority authority;
        final MembershipService memberService;
        final JoinRequestService joinService;
        final InviteService inviteService;
        final CommunityQuarantineStore store;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(JoinRequestEntity.class)
                    .addAnnotatedClass(InviteEntity.class).addAnnotatedClass(BanEntity.class)
                    .addAnnotatedClass(ModerationLogEntity.class).addAnnotatedClass(OutboxEvent.class);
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
            requests = factory.getRepository(JoinRequestRepository.class);
            invites = factory.getRepository(InviteRepository.class);
            var bans = factory.getRepository(BanRepository.class);
            var moderation = new CommunityModerationLog(factory.getRepository(ModerationLogRepository.class), clock);
            var events = new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(), clock);
            authority = spy(new CommunityAuthority(communities, memberships, bans, clock));
            var privacy = mock(PrivacyDecisionService.class);
            when(privacy.canCompleteMutualAction(any(), any())).thenReturn(PrivacyDecision.allow());
            when(privacy.canViewProfile(any(), any())).thenReturn(PrivacyDecision.allow());
            when(privacy.canInteract(any(), any(), any(), any())).thenReturn(PrivacyDecision.allow());
            var accounts = mock(AccountDirectory.class);
            when(accounts.findById(any())).thenReturn(Optional.of(mock(AccountDirectory.Account.class)));
            var projector = new CommunityProjector(memberships, requests, bans, accounts, clock);
            var props = PropertiesFixture.defaults();
            var cursor = new SignedCursor(props, clock);
            memberService = new MembershipService(communities, memberships, requests, invites, bans, authority,
                    projector, moderation, events, cursor, props, privacy, clock);
            joinService = new JoinRequestService(requests, authority, projector, memberService, moderation,
                    cursor, props, privacy, clock);
            inviteService = new InviteService(invites, communities, memberships, authority, projector, memberService,
                    privacy, accounts, events, clock);
            store = new CommunityQuarantineStore(jdbc);
        }

        UUID community(boolean approval) {
            UUID id = UUID.randomUUID();
            ids.add(id);
            tx.executeWithoutResult(s -> {
                communities.saveAndFlush(CommunityEntity.create(id, "fixture-" + id, "Fixture", null,
                        CommunityVisibility.PUBLIC, null, owner, approval, false, true, NOW));
                memberships.save(MembershipEntity.owner(id, owner, NOW));
            });
            return id;
        }

        UUID pending(UUID c, UUID user) {
            UUID id = UUID.randomUUID();
            tx.executeWithoutResult(s -> requests.save(JoinRequestEntity.pending(id, c, user, "Fixture", NOW)));
            return id;
        }

        UUID pendingInvite(UUID c, UUID user) {
            UUID id = UUID.randomUUID();
            tx.executeWithoutResult(s -> invites.save(InviteEntity.pending(id, c, owner, user, NOW)));
            return id;
        }

        void quarantine(UUID c) {
            tx.executeWithoutResult(s -> store.apply(c, owner, UUID.randomUUID(), UUID.randomUUID(),
                    clock.instant(), clock.instant().plus(Duration.ofHours(24)), com.nexora.communities.api.CommunityQuarantine.PublicReasonCode.SPAM));
        }

        MembershipService.JoinOutcome join(UUID user, UUID c) {
            return tx.execute(s -> memberService.join(principal(user), c, null));
        }

        void approve(UUID c, UUID request) {
            tx.executeWithoutResult(s -> joinService.approve(ownerActor, c, request));
        }

        void accept(UUID user, UUID invite) {
            tx.executeWithoutResult(s -> inviteService.accept(principal(user), invite));
        }

        UUID sendInvite(UUID c, UUID user) {
            return tx.execute(s -> inviteService.invite(ownerActor, c, user));
        }

        int members(UUID c) {
            return jdbc.queryForObject("SELECT member_count FROM communities_community WHERE id=?", Integer.class, c);
        }

        String requestState(UUID id) {
            return jdbc.queryForObject("SELECT state FROM communities_join_request WHERE id=?", String.class, id);
        }

        String inviteState(UUID id) {
            return jdbc.queryForObject("SELECT state FROM communities_invite WHERE id=?", String.class, id);
        }

        int requests(UUID c, UUID user) {
            return jdbc.queryForObject("SELECT count(*) FROM communities_join_request WHERE community_id=? AND user_id=?",
                    Integer.class, c, user);
        }

        int inviteRows(UUID c, UUID user) {
            return jdbc.queryForObject("SELECT count(*) FROM communities_invite WHERE community_id=? AND invitee_id=?",
                    Integer.class, c, user);
        }

        int growthEvents(UUID c) {
            return jdbc.queryForObject("""
                    SELECT count(*) FROM platform_outbox_event WHERE payload->>'communityId'=?
                        AND event_type IN ('communities.MemberJoined','communities.JoinRequested','communities.MemberInvited')
                    """, Integer.class, c.toString());
        }

        @Override public void close() {
            for (UUID id : ids) {
                jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'communityId'=?", id.toString());
                jdbc.update("DELETE FROM communities_community WHERE id=? AND owner_id=?", id, owner);
            }
            emf.close();
        }
    }
}
