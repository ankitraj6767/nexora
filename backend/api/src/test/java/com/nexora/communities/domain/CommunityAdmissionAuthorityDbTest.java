package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityRole;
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

/** Real synthetic moderator-current authority and ban versus absent membership/request/invitation races. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityAdmissionAuthorityDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @ParameterizedTest
    @ValueSource(booleans = {false,true})
    void banWinningAfterInitialJoinCheckPreventsAdmissionOrPendingRequest(boolean approval) throws Exception {
        try (var f = new Fixture(approval); var pool = Executors.newFixedThreadPool(2)) {
            var checked = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                call.callRealMethod();
                checked.countDown(); await(release); return null;
            }).when(f.authority).refuseIfBanned(f.community,f.target.userId());
            var join = pool.submit(() -> f.tx.execute(s -> f.membership.join(f.target,f.community,"fixture")));
            try {
                assertThat(checked.await(20,TimeUnit.SECONDS)).isTrue();
                f.ban(f.owner,"first");
                release.countDown();
                reject(join,ErrorCode.FORBIDDEN);
                assertThat(f.activeTarget()).isFalse();
                assertThat(f.pendingRequests()).isZero();
                assertThat(f.banReason()).contains("first");
                assertThat(f.growthEvents()).isZero();
            } finally { release.countDown(); }
        }
    }

    @Test void banWinningAfterInitialNewInviteCheckPreventsPendingInvite() throws Exception {
        try (var f = new Fixture(false); var pool = Executors.newFixedThreadPool(2)) {
            var checked = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                call.callRealMethod();
                checked.countDown(); await(release); return null;
            }).when(f.authority).refuseIfBanned(f.community,f.target.userId());
            var invite = pool.submit(() -> f.tx.execute(s -> f.inviteService.invite(f.owner,f.community,f.target.userId())));
            try {
                assertThat(checked.await(20,TimeUnit.SECONDS)).isTrue();
                f.ban(f.mod,"first");
                release.countDown();
                reject(invite,ErrorCode.FORBIDDEN);
                assertThat(f.pendingInvites()).isZero();
                assertThat(f.activeTarget()).isFalse();
                assertThat(f.growthEvents()).isZero();
            } finally { release.countDown(); }
        }
    }

    @ParameterizedTest
    @ValueSource(booleans = {false,true})
    void moderatorDemotionAfterInitialDecisionCheckPreventsApprovalOrDenial(boolean approve) throws Exception {
        try (var f = new Fixture(true); var pool = Executors.newFixedThreadPool(2)) {
            UUID request = f.pending();
            var read = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                Object result=call.callRealMethod();
                read.countDown(); await(release); return result;
            }).when(f.authority).requireModerator(f.mod,f.community);
            var stale=pool.submit(() -> f.tx.executeWithoutResult(s -> {
                if(approve) f.joinService.approve(f.mod,f.community,request);
                else f.joinService.deny(f.mod,f.community,request,"fixture");
            }));
            try {
                assertThat(read.await(20,TimeUnit.SECONDS)).isTrue();
                f.demote();
                release.countDown();
                reject(stale,ErrorCode.CONFLICT);
                assertThat(f.pendingRequests()).isOne();
                assertThat(f.activeTarget()).isFalse();
                assertThat(f.logs(approve?"JOIN_REQUEST_APPROVED":"JOIN_REQUEST_DENIED")).isZero();
                assertThat(f.growthEvents()).isZero();
            } finally { release.countDown(); }
        }
    }

    @Test void moderatorDemotionAfterInitialUnbanCheckCannotLiftBan() throws Exception {
        try (var f = new Fixture(false); var pool = Executors.newFixedThreadPool(2)) {
            f.ban(f.owner,"original");
            var read = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                Object result=call.callRealMethod();
                read.countDown(); await(release); return result;
            }).when(f.authority).requireModerator(f.mod,f.community);
            var stale=pool.submit(() -> f.unban(f.mod));
            try {
                assertThat(read.await(20,TimeUnit.SECONDS)).isTrue();
                f.demote();
                release.countDown();
                reject(stale,ErrorCode.CONFLICT);
                assertThat(f.banReason()).contains("original");
                assertThat(f.logs("MEMBER_UNBANNED")).isZero();
            } finally { release.countDown(); }
        }
    }

    @Test void twoBansForAbsentMemberSerializeWithoutDuplicateAndFreshUnbanDoesNotAdmit() throws Exception {
        try (var f = new Fixture(false); var pool = Executors.newFixedThreadPool(2)) {
            var held=new CountDownLatch(1);
            var release=new CountDownLatch(1);
            var first=pool.submit(() -> f.tx.executeWithoutResult(s -> {
                f.membership.ban(f.owner,f.community,f.target.userId(),"first",null);
                held.countDown(); await(release);
            }));
            try {
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(() -> f.ban(f.mod,"second"));
                assertThatThrownBy(() -> second.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                first.get(30,TimeUnit.SECONDS);
                second.get(30,TimeUnit.SECONDS);
                assertThat(f.banReason()).contains("second");
                assertThat(f.logs("MEMBER_BANNED")).isEqualTo(2);
                assertThat(f.activeTarget()).isFalse();
                f.unban(f.owner);
                assertThat(f.banReason()).isEmpty();
                assertThat(f.activeTarget()).isFalse();
                assertThat(f.logs("MEMBER_UNBANNED")).isOne();
            } finally { release.countDown(); }
        }
    }

    @Test void unbanWaitsForCurrentBanBeforeReadingAbsentTargetRow() throws Exception {
        try (var f = new Fixture(false); var pool = Executors.newFixedThreadPool(2)) {
            var held=new CountDownLatch(1);
            var release=new CountDownLatch(1);
            var first=pool.submit(() -> f.tx.executeWithoutResult(s -> {
                f.membership.ban(f.owner,f.community,f.target.userId(),"first",null);
                held.countDown(); await(release);
            }));
            try {
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(() -> f.unban(f.mod));
                assertThatThrownBy(() -> second.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                first.get(30,TimeUnit.SECONDS);
                second.get(30,TimeUnit.SECONDS);
                assertThat(f.banReason()).isEmpty();
                assertThat(f.logs("MEMBER_BANNED")).isOne();
                assertThat(f.logs("MEMBER_UNBANNED")).isOne();
                assertThat(f.activeTarget()).isFalse();
            } finally { release.countDown(); }
        }
    }

    private static void reject(Future<?> future,ErrorCode expected) {
        assertThatThrownBy(() -> future.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                ExecutionException.class,e -> assertThat(e.getCause()).isInstanceOfSatisfying(
                        NexoraException.class,n -> assertThat(n.code()).isEqualTo(expected)));
    }

    private static void await(CountDownLatch latch) {
        try {
            if(!latch.await(25,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");
        } catch(InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID community=UUID.randomUUID();
        final NexoraPrincipal owner=principal(),mod=principal(),target=principal();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final JoinRequestRepository requests;
        final CommunityAuthority authority;
        final MembershipService membership;
        final JoinRequestService joinService;
        final InviteService inviteService;

        Fixture(boolean approval) {
            var ds=ThrowawayPostgres.dataSource();
            jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(JoinRequestEntity.class)
                    .addAnnotatedClass(InviteEntity.class).addAnnotatedClass(BanEntity.class)
                    .addAnnotatedClass(ModerationLogEntity.class).addAnnotatedClass(OutboxEvent.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            communities=factory.getRepository(CommunityRepository.class);
            memberships=factory.getRepository(MembershipRepository.class);
            requests=factory.getRepository(JoinRequestRepository.class);
            var invites=factory.getRepository(InviteRepository.class);
            var bans=factory.getRepository(BanRepository.class);
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            var moderation=new CommunityModerationLog(factory.getRepository(ModerationLogRepository.class),clock);
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            authority=spy(new CommunityAuthority(communities,memberships,bans,clock));
            var privacy=mock(PrivacyDecisionService.class);
            when(privacy.canCompleteMutualAction(any(),any())).thenReturn(PrivacyDecision.allow());
            when(privacy.canViewProfile(any(),any())).thenReturn(PrivacyDecision.allow());
            when(privacy.canInteract(any(),any(),any(),any())).thenReturn(PrivacyDecision.allow());
            var accounts=mock(AccountDirectory.class);
            when(accounts.findById(any())).thenReturn(Optional.of(mock(AccountDirectory.Account.class)));
            var projector=new CommunityProjector(memberships,requests,bans,accounts,clock);
            var props=PropertiesFixture.defaults();
            var cursor=new SignedCursor(props,clock);
            membership=new MembershipService(communities,memberships,requests,invites,bans,authority,
                    projector,moderation,events,cursor,props,privacy,clock);
            joinService=new JoinRequestService(requests,authority,projector,membership,moderation,
                    cursor,props,privacy,clock);
            inviteService=new InviteService(invites,communities,memberships,authority,projector,membership,
                    privacy,accounts,events,clock);
            tx.executeWithoutResult(s -> {
                communities.saveAndFlush(CommunityEntity.create(community,"fixture-"+community,"Fixture",null,
                        CommunityVisibility.PUBLIC,null,owner.userId(),approval,false,true,NOW));
                memberships.save(MembershipEntity.owner(community,owner.userId(),NOW));
                var moderator=MembershipEntity.member(community,mod.userId(),NOW);
                moderator.assignRole(CommunityRole.MODERATOR);
                memberships.save(moderator);
            });
        }

        void demote() {
            tx.executeWithoutResult(s -> {
                java.util.stream.Stream.of(owner.userId(),mod.userId()).sorted()
                        .forEach(id -> memberships.lockCurrentMembership(community,id));
                communities.lockCurrentOwner(community).orElseThrow();
                jdbc.update("UPDATE communities_membership SET community_role='MEMBER' WHERE community_id=? AND user_id=?",
                        community,mod.userId());
            });
        }

        UUID pending() {
            UUID id=UUID.randomUUID();
            tx.executeWithoutResult(s -> requests.save(JoinRequestEntity.pending(id,community,target.userId(),"fixture",NOW)));
            return id;
        }

        void ban(NexoraPrincipal actor,String reason) {
            tx.executeWithoutResult(s -> membership.ban(actor,community,target.userId(),reason,null));
        }

        void unban(NexoraPrincipal actor) {
            tx.executeWithoutResult(s -> membership.unban(actor,community,target.userId()));
        }

        Optional<String> banReason() {
            return jdbc.query("SELECT reason FROM communities_ban WHERE community_id=? AND user_id=?",
                    (r,n)->r.getString(1),community,target.userId()).stream().findFirst();
        }

        boolean activeTarget() {
            return jdbc.queryForObject("SELECT count(*)>0 FROM communities_membership WHERE community_id=? AND user_id=? AND status='ACTIVE'",
                    Boolean.class,community,target.userId());
        }

        int pendingRequests() {
            return jdbc.queryForObject("SELECT count(*) FROM communities_join_request WHERE community_id=? AND user_id=? AND state='PENDING'",
                    Integer.class,community,target.userId());
        }

        int pendingInvites() {
            return jdbc.queryForObject("SELECT count(*) FROM communities_invite WHERE community_id=? AND invitee_id=? AND state='PENDING'",
                    Integer.class,community,target.userId());
        }

        int growthEvents() {
            return jdbc.queryForObject("""
                    SELECT count(*) FROM platform_outbox_event WHERE payload->>'communityId'=?
                        AND event_type IN ('communities.MemberJoined','communities.JoinRequested','communities.MemberInvited')
                    """,Integer.class,community.toString());
        }

        int logs(String action) {
            return jdbc.queryForObject("SELECT count(*) FROM communities_moderation_log WHERE community_id=? AND action=?",
                    Integer.class,community,action);
        }

        @Override public void close() {
            jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'communityId'=?",community.toString());
            jdbc.update("DELETE FROM communities_community WHERE id=?",community);
            emf.close();
        }
    }
}
