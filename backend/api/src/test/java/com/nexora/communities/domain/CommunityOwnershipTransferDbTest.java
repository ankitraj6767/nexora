package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.api.CommunityRole;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.communities.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.CurrentRoleAuthorityService;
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
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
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

/** Actual synthetic community owner transfer, lifecycle authority, and quarantine row races. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityOwnershipTransferDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void staleOrdinarySettingsCannotRestoreFormerOwnerAfterTransfer() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community(false), heir = UUID.randomUUID();
            f.join(heir, c);
            var loaded = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var stale = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                var community = f.communities.findActiveById(c).orElseThrow();
                loaded.countDown();
                await(release);
                community.describe("Synthetic setting after handover");
                f.communities.save(community);
            }));
            try {
                assertThat(loaded.await(20, TimeUnit.SECONDS)).isTrue();
                assertThat(f.transfer(c, heir).ownerId()).isEqualTo(heir);
                release.countDown();
                stale.get(30, TimeUnit.SECONDS);
                assertThat(f.currentOwner(c)).isEqualTo(heir);
                assertThat(f.owners(c)).isOne();
            } finally {
                release.countDown();
            }
        }
    }

    @Test void transferWinningAgainstStaleLeaveMustRetainActiveNewOwner() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community(false), heir = UUID.randomUUID();
            f.join(heir, c);
            NexoraPrincipal actor = principal(heir);
            var loaded = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                Object result = call.callRealMethod();
                loaded.countDown(); await(release); return result;
            }).when(f.authority).requireMember(eq(actor), eq(c));
            var stale = pool.submit(() -> f.tx.executeWithoutResult(s -> f.memberService.leave(actor, c)));
            try {
                assertThat(loaded.await(20, TimeUnit.SECONDS)).isTrue();
                assertThat(f.transfer(c, heir).ownerId()).isEqualTo(heir);
                release.countDown();
                assertThatThrownBy(() -> stale.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOf(NexoraException.class));
                assertThat(f.currentOwner(c)).isEqualTo(heir);
                assertThat(f.owners(c)).isOne();
                assertThat(f.members(c)).isEqualTo(2);
            } finally {
                release.countDown();
            }
        }
    }

    @Test void activeQuarantinePreservesOwnerUntilExactExpiry() {
        try (var f = new Fixture()) {
            UUID c = f.community(false), heir = UUID.randomUUID();
            f.join(heir, c);
            f.quarantine(c);
            code(ErrorCode.FORBIDDEN, () -> f.transfer(c, heir));
            assertThat(f.currentOwner(c)).isEqualTo(f.owner);
            assertThat(f.owners(c)).isOne();
            f.clock.now = NOW.plus(Duration.ofHours(24));
            var result = f.transfer(c, heir);
            assertThat(result.ownerId()).isEqualTo(heir);
            assertThat(result.viewerRole()).isEqualTo(CommunityRole.MODERATOR);
            assertThat(f.owners(c)).isOne();
        }
    }

    @Test void onlyOneConcurrentTransferByFormerOwnerCanCommit() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community(false), first = UUID.randomUUID(), second = UUID.randomUUID();
            f.join(first, c); f.join(second, c);
            var loaded = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var once = new java.util.concurrent.atomic.AtomicBoolean();
            doAnswer(call -> {
                Object result = call.callRealMethod();
                if (once.compareAndSet(false, true)) { loaded.countDown(); await(release); }
                return result;
            }).when(f.authority).requireOwner(eq(f.ownerActor), eq(c));
            var stale = pool.submit(() -> f.transfer(c, first));
            try {
                assertThat(loaded.await(20, TimeUnit.SECONDS)).isTrue();
                assertThat(f.transfer(c, second).ownerId()).isEqualTo(second);
                release.countDown();
                assertThatThrownBy(() -> stale.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOf(NexoraException.class));
                assertThat(f.currentOwner(c)).isEqualTo(second);
                assertThat(f.owners(c)).isOne();
            } finally {
                release.countDown();
            }
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"ASSIGN", "UPDATE", "CLOSE"})
    void staleFormerOwnerCannotMutateAfterTransfer(String action) throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community(false), heir = UUID.randomUUID();
            f.join(heir, c);
            var loaded = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var once = new java.util.concurrent.atomic.AtomicBoolean();
            doAnswer(call -> {
                Object result = call.callRealMethod();
                if (once.compareAndSet(false, true)) { loaded.countDown(); await(release); }
                return result;
            }).when(f.authority).requireOwner(eq(f.ownerActor), eq(c));
            var stale = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                switch (action) {
                    case "ASSIGN" -> f.memberService.assignRole(f.ownerActor, c, heir, CommunityRole.MEMBER);
                    case "UPDATE" -> f.communityService.update(f.ownerActor, c,
                            new CommunityService.UpdateCommand("Stale synthetic edit", null, null, null, null, null, null, null, null));
                    case "CLOSE" -> f.communityService.close(f.ownerActor, c);
                    default -> throw new AssertionError(action);
                }
            }));
            try {
                assertThat(loaded.await(20, TimeUnit.SECONDS)).isTrue();
                assertThat(f.transfer(c, heir).ownerId()).isEqualTo(heir);
                release.countDown();
                assertThatThrownBy(() -> stale.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOf(NexoraException.class));
                assertThat(f.currentOwner(c)).isEqualTo(heir);
                assertThat(f.owners(c)).isOne();
                assertThat(f.jdbc.queryForObject("SELECT deleted_at IS NULL FROM communities_community WHERE id=?",
                        Boolean.class,c)).isTrue();
                assertThat(f.jdbc.queryForObject("SELECT name FROM communities_community WHERE id=?",String.class,c))
                        .isEqualTo("Fixture");
            } finally {
                release.countDown();
            }
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"REMOVE", "BAN"})
    void staleModeratorCannotRemoveNewOwner(String action) throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID c = f.community(false), heir = UUID.randomUUID(), moderator = UUID.randomUUID();
            f.join(heir, c); f.join(moderator, c);
            f.tx.executeWithoutResult(s -> f.memberService.assignRole(f.ownerActor,c,moderator,CommunityRole.MODERATOR));
            var actor = principal(moderator);
            var loaded = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                Object result = call.callRealMethod();
                loaded.countDown(); await(release); return result;
            }).when(f.authority).requireModerator(eq(actor),eq(c));
            var stale = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                if ("REMOVE".equals(action)) f.memberService.removeMember(actor,c,heir,"Synthetic removal");
                else f.memberService.ban(actor,c,heir,"Synthetic ban",null);
            }));
            try {
                assertThat(loaded.await(20, TimeUnit.SECONDS)).isTrue();
                assertThat(f.transfer(c, heir).ownerId()).isEqualTo(heir);
                release.countDown();
                assertThatThrownBy(() -> stale.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOf(NexoraException.class));
                assertThat(f.currentOwner(c)).isEqualTo(heir);
                assertThat(f.owners(c)).isOne();
                assertThat(f.members(c)).isEqualTo(3);
                assertThat(f.jdbc.queryForObject("SELECT count(*) FROM communities_ban WHERE community_id=? AND user_id=?",
                        Integer.class,c,heir)).isZero();
            } finally {
                release.countDown();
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
        final Set<UUID> syntheticAccounts = new HashSet<>();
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
        final CommunityService communityService;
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
            communityService = new CommunityService(communities, memberships, authority, projector, moderation,
                    mock(RateLimiter.class), events, cursor, props, clock, new CurrentRoleAuthorityService(jdbc,clock));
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

        com.nexora.communities.api.CommunityView transfer(UUID c, UUID heir) {
            return tx.execute(s -> communityService.transferOwnership(ownerActor, c, heir));
        }

        UUID currentOwner(UUID c) {
            return jdbc.queryForObject("SELECT owner_id FROM communities_community WHERE id=?", UUID.class, c);
        }

        int owners(UUID c) {
            return jdbc.queryForObject("SELECT count(*) FROM communities_membership WHERE community_id=? AND status='ACTIVE' AND community_role='OWNER'", Integer.class, c);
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
            if (syntheticAccounts.add(user)) {
                String handle = "co" + user.toString().replace("-", "").substring(0, 19);
                jdbc.update("""
                        INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region,account_type)
                        VALUES (?,?,?,?,'ACTIVE','ADULT_18_PLUS','ROW','PERSONAL')
                        """,user,handle,handle,"Synthetic member");
            }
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
                jdbc.update("DELETE FROM communities_community WHERE id=?", id);
            }
            for (UUID user : syntheticAccounts) jdbc.update("DELETE FROM identity_user WHERE id=?",user);
            emf.close();
        }
    }
}
