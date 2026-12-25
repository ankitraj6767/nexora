package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityEvents;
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
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class InviteDecisionDbTest {
    @Test void ownInvitationDecisionsAndBanKeepOneDurableMembershipOutcome() throws Exception {
        var ds=ThrowawayPostgres.dataSource();
        var cfg=new Configuration().addAnnotatedClass(CommunityEntity.class).addAnnotatedClass(MembershipEntity.class)
                .addAnnotatedClass(JoinRequestEntity.class).addAnnotatedClass(InviteEntity.class).addAnnotatedClass(BanEntity.class)
                .addAnnotatedClass(ModerationLogEntity.class).addAnnotatedClass(OutboxEvent.class);
        cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
        UUID community=UUID.randomUUID(),owner=UUID.randomUUID(),moderator=UUID.randomUUID();
        var fixtures=java.util.stream.IntStream.range(0,9).mapToObj(i -> new Fixture(UUID.randomUUID(),UUID.randomUUID())).toList();
        var accept=fixtures.get(0);var decline=fixtures.get(1);var opposite=fixtures.get(2);var banned=fixtures.get(3);
        var already=fixtures.get(4);var expired=fixtures.get(5);var blocked=fixtures.get(6);
        var banFirst=fixtures.get(7);var acceptFirst=fixtures.get(8);
        Instant now=Instant.parse("2026-12-01T10:00:00Z");var clock=new AdjustableClock(now);
        var jdbc=new JdbcTemplate(ds);var props=PropertiesFixture.defaults();
        try(EntityManagerFactory emf=cfg.buildSessionFactory();var pool=Executors.newFixedThreadPool(2)) {
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            var tx=new TransactionTemplate(manager);var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            var communities=factory.getRepository(CommunityRepository.class);var memberships=factory.getRepository(MembershipRepository.class);
            var invites=factory.getRepository(InviteRepository.class);var joins=factory.getRepository(JoinRequestRepository.class);
            var bans=factory.getRepository(BanRepository.class);
            var moderation=new CommunityModerationLog(factory.getRepository(ModerationLogRepository.class),clock);
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            var authority=new CommunityAuthority(communities,memberships,bans,clock);var privacy=mock(PrivacyDecisionService.class);
            when(privacy.canCompleteMutualAction(any(),any())).thenReturn(PrivacyDecision.allow());
            when(privacy.canCompleteMutualActionBatch(any(),any())).thenAnswer(call -> {
                Collection<UUID> ids=call.getArgument(1);Map<UUID,PrivacyDecision> result=new HashMap<>();
                ids.forEach(id->result.put(id,PrivacyDecision.allow()));return result;
            });
            when(privacy.canViewProfile(any(),any())).thenReturn(PrivacyDecision.allow());
            when(privacy.canInteract(any(),any(),any(),any())).thenReturn(PrivacyDecision.allow());
            var accounts=mock(AccountDirectory.class);when(accounts.findById(any())).thenReturn(Optional.of(mock(AccountDirectory.Account.class)));
            when(accounts.findAllById(any())).thenAnswer(call -> {
                Collection<UUID> ids=call.getArgument(0);return ids.stream().distinct().map(id->new AccountDirectory.Account(
                        id,"fixture","Fixture",NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                        "en","UTC","ROW",null,false,false)).toList();
            });
            var projector=new CommunityProjector(memberships,joins,bans,accounts,clock);var cursor=new SignedCursor(props,clock);
            var memberService=new MembershipService(communities,memberships,joins,invites,bans,authority,projector,moderation,events,cursor,props,privacy,clock);
            var service=new InviteService(invites,communities,memberships,authority,projector,memberService,privacy,accounts,events,clock);
            tx.executeWithoutResult(s -> {
                var c=CommunityEntity.create(community,"invite-"+community,"Invite fixture",null,
                        CommunityVisibility.RESTRICTED,null,owner,true,false,true,now.minusSeconds(10));
                c.adjustMemberCount(2);em.persist(c);em.flush();
                em.persist(MembershipEntity.owner(community,owner,now.minusSeconds(10)));
                var mod=MembershipEntity.member(community,moderator,now.minusSeconds(10));mod.assignRole(CommunityRole.MODERATOR);em.persist(mod);
                em.persist(MembershipEntity.member(community,already.user(),now.minusSeconds(10)));
                fixtures.forEach(f -> {var invite=InviteEntity.pending(f.id(),community,owner,f.user(),now.minusSeconds(5));
                    if(f.equals(expired)) invite.expire(now.minusSeconds(1));em.persist(invite);});
            });
            assertCode(ErrorCode.NOT_FOUND,()->tx.executeWithoutResult(s->service.accept(principal(decline.user()),accept.id())));
            assertCode(ErrorCode.NOT_FOUND,()->tx.executeWithoutResult(s->service.decline(principal(accept.user()),decline.id())));
            assertCode(ErrorCode.NOT_FOUND,()->tx.executeWithoutResult(s->service.accept(principal(expired.user()),expired.id())));
            assertCode(ErrorCode.NOT_FOUND,()->tx.executeWithoutResult(s->service.decline(principal(expired.user()),expired.id())));
            when(privacy.canCompleteMutualAction(argThat(a->a!=null&&a.userId().equals(blocked.user())),eq(owner))).thenReturn(
                    PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,PrivacyDecision.Rule.BLOCK,"BLOCKED_EITHER_DIRECTION"));
            assertCode(ErrorCode.NOT_FOUND,()->tx.executeWithoutResult(s->service.accept(principal(blocked.user()),blocked.id())));
            tx.executeWithoutResult(s->service.decline(principal(blocked.user()),blocked.id()));
            assertThat(joinedEvents(jdbc,community,blocked.user())).isZero();

            assertThat(compete(pool,()->tx.executeWithoutResult(s->service.accept(principal(accept.user()),accept.id())),
                    ()->tx.executeWithoutResult(s->service.accept(principal(accept.user()),accept.id())))).containsExactly("OK","OK");
            assertThat(tx.execute(s->invites.findById(accept.id()).orElseThrow()).getState()).isEqualTo(InviteEntity.State.ACCEPTED);
            assertThat(tx.<Optional<MembershipEntity>>execute(s->memberships.findActive(community,accept.user()))).isPresent();
            assertThat(joinedEvents(jdbc,community,accept.user())).isEqualTo(1);
            assertCode(ErrorCode.CONFLICT,()->tx.executeWithoutResult(s->service.decline(principal(accept.user()),accept.id())));

            assertThat(compete(pool,()->tx.executeWithoutResult(s->service.decline(principal(decline.user()),decline.id())),
                    ()->tx.executeWithoutResult(s->service.decline(principal(decline.user()),decline.id())))).containsExactly("OK","OK");
            assertThat(tx.execute(s->invites.findById(decline.id()).orElseThrow()).getState()).isEqualTo(InviteEntity.State.DECLINED);
            assertThat(joinedEvents(jdbc,community,decline.user())).isZero();
            assertCode(ErrorCode.CONFLICT,()->tx.executeWithoutResult(s->service.accept(principal(decline.user()),decline.id())));
            assertCode(ErrorCode.FORBIDDEN,()->tx.execute(s->service.invite(principal(owner),community,decline.user())));

            var competing=compete(pool,()->tx.executeWithoutResult(s->service.accept(principal(opposite.user()),opposite.id())),
                    ()->tx.executeWithoutResult(s->service.decline(principal(opposite.user()),opposite.id())));
            assertThat(competing).containsExactlyInAnyOrder("OK","CONFLICT");
            var oppositeState=tx.execute(s->invites.findById(opposite.id()).orElseThrow()).getState();
            assertThat(oppositeState).isIn(InviteEntity.State.ACCEPTED,InviteEntity.State.DECLINED);
            boolean admitted=oppositeState==InviteEntity.State.ACCEPTED;
            assertThat(tx.<Optional<MembershipEntity>>execute(s->memberships.findActive(community,opposite.user())).isPresent()).isEqualTo(admitted);
            assertThat(joinedEvents(jdbc,community,opposite.user())).isEqualTo(admitted?1:0);

            var banOutcome=compete(pool,()->tx.executeWithoutResult(s->service.accept(principal(banned.user()),banned.id())),
                    ()->tx.executeWithoutResult(s->memberService.ban(principal(moderator),community,banned.user(),"fixture ban",null)));
            assertThat(banOutcome.get(1)).isEqualTo("OK");assertThat(banOutcome.getFirst()).isIn("OK","FORBIDDEN");
            assertThat(tx.<Optional<MembershipEntity>>execute(s->memberships.findActive(community,banned.user()))).isEmpty();
            assertThat(tx.<Optional<BanEntity>>execute(s->bans.findAny(community,banned.user()))).isPresent();
            assertCode(ErrorCode.FORBIDDEN,()->tx.executeWithoutResult(s->service.accept(principal(banned.user()),banned.id())));
            assertThat(joinedEvents(jdbc,community,banned.user())).isEqualTo(banOutcome.getFirst().equals("OK")?1:0);
            // Deliberately hold each winning transaction open before the overlapping opposite path starts.
            assertThat(ordered(pool,tx,()->memberService.ban(principal(moderator),community,banFirst.user(),"fixture ban first",null),
                    ()->service.accept(principal(banFirst.user()),banFirst.id()))).containsExactly("OK","FORBIDDEN");
            assertThat(tx.<Optional<MembershipEntity>>execute(s->memberships.findActive(community,banFirst.user()))).isEmpty();
            assertThat(joinedEvents(jdbc,community,banFirst.user())).isZero();
            assertThat(ordered(pool,tx,()->service.accept(principal(acceptFirst.user()),acceptFirst.id()),
                    ()->memberService.ban(principal(moderator),community,acceptFirst.user(),"fixture accept first",null)))
                    .containsExactly("OK","OK");
            assertThat(tx.<Optional<MembershipEntity>>execute(s->memberships.findActive(community,acceptFirst.user()))).isEmpty();
            assertThat(joinedEvents(jdbc,community,acceptFirst.user())).isEqualTo(1);


            tx.executeWithoutResult(s->service.accept(principal(already.user()),already.id()));
            assertThat(tx.execute(s->invites.findById(already.id()).orElseThrow()).getState()).isEqualTo(InviteEntity.State.ACCEPTED);
            assertThat(joinedEvents(jdbc,community,already.user())).isZero();
            clock.time=now.plusSeconds(5);
            tx.executeWithoutResult(s->memberService.leave(principal(accept.user()),community));
            assertCode(ErrorCode.CONFLICT,()->tx.executeWithoutResult(s->service.accept(principal(accept.user()),accept.id())));
            assertThat(tx.<UUID>execute(s->service.invite(principal(owner),community,accept.user()))).isEqualTo(accept.id());
            var reissued=tx.execute(s->invites.findById(accept.id()).orElseThrow());
            assertThat(reissued.getState()).isEqualTo(InviteEntity.State.PENDING);assertThat(reissued.getCreatedAt()).isEqualTo(clock.instant());
            assertThat(tx.<Long>execute(s->service.pendingCount(principal(accept.user())))).isEqualTo(1);
            assertThat(tx.execute(s->communities.findActiveById(community).orElseThrow()).getMemberCount())
                    .isEqualTo(tx.<Long>execute(s->memberships.countActive(community)).intValue());
        }finally{
            jdbc.update("DELETE FROM platform_outbox_event WHERE aggregate_type='community' AND aggregate_id=?",community);
            jdbc.update("DELETE FROM communities_community WHERE id=?",community);
        }
    }
    private record Fixture(UUID id,UUID user){}
    private static int joinedEvents(JdbcTemplate db,UUID community,UUID user){return db.queryForObject(
            "SELECT count(*) FROM platform_outbox_event WHERE aggregate_id=? AND event_type=? AND payload->>'userId'=?",
            Integer.class,community,CommunityEvents.MemberJoined.TYPE,user.toString());}
    private static List<String> compete(ExecutorService pool,Runnable a,Runnable b)throws Exception{
        var go=new CountDownLatch(1);var first=pool.submit(()->{go.await();return receipt(a);});var second=pool.submit(()->{go.await();return receipt(b);});
        go.countDown();return List.of(first.get(30,TimeUnit.SECONDS),second.get(30,TimeUnit.SECONDS));
    }
    private static List<String> ordered(ExecutorService pool,TransactionTemplate tx,Runnable first,Runnable second)throws Exception {
        var firstWritten=new CountDownLatch(1);var secondStarted=new CountDownLatch(1);var release=new CountDownLatch(1);
        var a=pool.submit(()->receipt(()->tx.executeWithoutResult(s->{first.run();firstWritten.countDown();
            try{if(!release.await(20,TimeUnit.SECONDS))throw new IllegalStateException("fixture timeout");}
            catch(InterruptedException ex){Thread.currentThread().interrupt();throw new IllegalStateException(ex);}})));
        try {
            assertThat(firstWritten.await(20,TimeUnit.SECONDS)).isTrue();
            var b=pool.submit(()->{secondStarted.countDown();return receipt(()->tx.executeWithoutResult(s->second.run()));});
            assertThat(secondStarted.await(20,TimeUnit.SECONDS)).isTrue();release.countDown();
            return List.of(a.get(30,TimeUnit.SECONDS),b.get(30,TimeUnit.SECONDS));
        } finally {release.countDown();}
    }
    private static String receipt(Runnable op){try{op.run();return "OK";}catch(NexoraException e){return e.code().name();}}
    private static void assertCode(ErrorCode code,Runnable op){assertThatThrownBy(op::run).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(code));}
    private static NexoraPrincipal principal(UUID user){return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),
            NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");}
    private static final class AdjustableClock extends Clock {
        volatile Instant time;AdjustableClock(Instant time){this.time=time;}
        @Override public Instant instant(){return time;}@Override public ZoneId getZone(){return ZoneOffset.UTC;}@Override public Clock withZone(ZoneId zone){return this;}
    }
}
