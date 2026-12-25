package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityEvents;
import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.*;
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

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class JoinRequestDecisionDbTest {
    @Test
    void scopedPendingDecisionHasOneDurableMembershipAndModerationOutcome() throws Exception {
        var ds=ThrowawayPostgres.dataSource();
        var cfg=new Configuration().addAnnotatedClass(CommunityEntity.class).addAnnotatedClass(MembershipEntity.class)
                .addAnnotatedClass(JoinRequestEntity.class).addAnnotatedClass(BanEntity.class).addAnnotatedClass(InviteEntity.class)
                .addAnnotatedClass(ModerationLogEntity.class).addAnnotatedClass(OutboxEvent.class);
        cfg.getProperties().put("hibernate.connection.datasource",ds);
        cfg.setProperty("hibernate.hbm2ddl.auto","validate");
        UUID community=UUID.randomUUID(), secondCommunity=UUID.randomUUID(), owner=UUID.randomUUID(), moderator=UUID.randomUUID();
        var requests=List.of(new Fixture(UUID.randomUUID(),UUID.randomUUID()),new Fixture(UUID.randomUUID(),UUID.randomUUID()),
                new Fixture(UUID.randomUUID(),UUID.randomUUID()),new Fixture(UUID.randomUUID(),UUID.randomUUID()));
        var approval=requests.get(0);var opposite=requests.get(1);var withdrawal=requests.get(2);var banned=requests.get(3);
        var now=Instant.parse("2026-12-01T10:00:00Z");var clock=Clock.fixed(now,ZoneOffset.UTC);
        var jdbc=new JdbcTemplate(ds);var props=PropertiesFixture.defaults();
        try(EntityManagerFactory emf=cfg.buildSessionFactory()){
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            var tx=new TransactionTemplate(manager);var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            var communities=factory.getRepository(CommunityRepository.class);
            var memberships=factory.getRepository(MembershipRepository.class);
            var joins=factory.getRepository(JoinRequestRepository.class);
            var bans=factory.getRepository(BanRepository.class);
            var moderation=new CommunityModerationLog(factory.getRepository(ModerationLogRepository.class),clock);
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            var authority=new CommunityAuthority(communities,memberships,bans,clock);
            var privacy=mock(PrivacyDecisionService.class);
            when(privacy.canCompleteMutualAction(any(),any())).thenReturn(PrivacyDecision.allow());
            var projector=mock(CommunityProjector.class);
            var cursor=new SignedCursor(props,clock);
            var memberService=new MembershipService(communities,memberships,joins,factory.getRepository(InviteRepository.class),bans,authority,projector,moderation,events,cursor,props,privacy,clock);
            var service=new JoinRequestService(joins,authority,projector,memberService,moderation,cursor,props,privacy,clock);
            tx.executeWithoutResult(s -> {
                var c=CommunityEntity.create(community,"fixture-"+community,"Fixture",null,
                        CommunityVisibility.RESTRICTED,null,owner,true,false,true,now.minusSeconds(10));
                c.adjustMemberCount(1);
                em.persist(c);
                em.persist(CommunityEntity.create(secondCommunity,"fixture-"+secondCommunity,"Other fixture",null,
                        CommunityVisibility.RESTRICTED,null,owner,true,false,true,now.minusSeconds(10)));
                em.flush();
                em.persist(MembershipEntity.owner(community,owner,now.minusSeconds(10)));
                var m=MembershipEntity.member(community,moderator,now.minusSeconds(9));m.assignRole(CommunityRole.MODERATOR);em.persist(m);
                em.persist(MembershipEntity.owner(secondCommunity,owner,now.minusSeconds(10)));
                requests.forEach(r -> em.persist(JoinRequestEntity.pending(r.id(),community,r.applicant(),"Fixture",now.minusSeconds(5))));
            });
            var actor=principal(owner);var otherMod=principal(moderator);
            assertCode(ErrorCode.NOT_FOUND,() -> tx.executeWithoutResult(s -> service.approve(actor,secondCommunity,approval.id())));
            assertCode(ErrorCode.NOT_FOUND,() -> tx.executeWithoutResult(s -> service.cancel(principal(UUID.randomUUID()),approval.id())));
            assertThat(tx.<Long>execute(s -> joins.countPending(community))).isEqualTo(4);

            var pool=Executors.newFixedThreadPool(2);
            try{
                assertThat(compete(pool,
                        () -> tx.executeWithoutResult(s -> service.approve(actor,community,approval.id())),
                        () -> tx.executeWithoutResult(s -> service.approve(otherMod,community,approval.id()))))
                        .containsExactlyInAnyOrder("OK","NOT_FOUND");
                assertThat(tx.execute(s -> joins.findById(approval.id()).orElseThrow()).getState()).isEqualTo(JoinRequestEntity.State.APPROVED);
                assertThat(tx.<Optional<MembershipEntity>>execute(s -> memberships.findActive(community,approval.applicant()))).isPresent();
                assertThat(tx.execute(s -> communities.findActiveById(community).orElseThrow()).getMemberCount()).isEqualTo(3);
                assertThat(logCount(jdbc,approval.id())).isEqualTo(1);
                assertThat(joinedEvents(jdbc,community,approval.applicant())).isEqualTo(1);
                assertCode(ErrorCode.NOT_FOUND,() -> tx.executeWithoutResult(s -> service.deny(otherMod,community,approval.id(),null)));

                assertThat(compete(pool,
                        () -> tx.executeWithoutResult(s -> service.approve(actor,community,opposite.id())),
                        () -> tx.executeWithoutResult(s -> service.deny(otherMod,community,opposite.id(),"fixture reason"))))
                        .containsExactlyInAnyOrder("OK","NOT_FOUND");
                var status=tx.execute(s -> joins.findById(opposite.id()).orElseThrow()).getState();
                assertThat(status).isIn(JoinRequestEntity.State.APPROVED,JoinRequestEntity.State.DENIED);
                boolean admitted=status==JoinRequestEntity.State.APPROVED;
                assertThat(tx.<Optional<MembershipEntity>>execute(s -> memberships.findActive(community,opposite.applicant())).isPresent()).isEqualTo(admitted);
                assertThat(logCount(jdbc,opposite.id())).isEqualTo(1);
                assertThat(joinedEvents(jdbc,community,opposite.applicant())).isEqualTo(admitted?1:0);

                assertThat(compete(pool,
                        () -> tx.executeWithoutResult(s -> service.approve(actor,community,withdrawal.id())),
                        () -> tx.executeWithoutResult(s -> service.cancel(principal(withdrawal.applicant()),withdrawal.id()))))
                        .containsExactlyInAnyOrder("OK","NOT_FOUND");
                var withdrawn=tx.execute(s -> joins.findById(withdrawal.id()).orElseThrow()).getState();
                assertThat(withdrawn).isIn(JoinRequestEntity.State.APPROVED,JoinRequestEntity.State.CANCELLED);
                boolean member=withdrawn==JoinRequestEntity.State.APPROVED;
                assertThat(tx.<Optional<MembershipEntity>>execute(s -> memberships.findActive(community,withdrawal.applicant())).isPresent()).isEqualTo(member);
                assertThat(logCount(jdbc,withdrawal.id())).isEqualTo(member?1:0);
                assertThat(joinedEvents(jdbc,community,withdrawal.applicant())).isEqualTo(member?1:0);

                // A concurrent ordinary ban always leaves the applicant out of the community.
                List<String> outcomes=compete(pool,
                        () -> tx.executeWithoutResult(s -> service.approve(actor,community,banned.id())),
                        () -> tx.executeWithoutResult(s -> memberService.ban(otherMod,community,banned.applicant(),"fixture ban",null)));
                assertThat(outcomes.get(1)).isEqualTo("OK");
                assertThat(outcomes.getFirst()).isIn("OK","NOT_FOUND");
                assertThat(tx.<Optional<MembershipEntity>>execute(s -> memberships.findActive(community,banned.applicant()))).isEmpty();
                assertThat(tx.<Optional<BanEntity>>execute(s -> bans.findAny(community,banned.applicant()))).isPresent();
                assertThat(tx.execute(s -> joins.findById(banned.id()).orElseThrow()).getState())
                        .isIn(JoinRequestEntity.State.APPROVED,JoinRequestEntity.State.DENIED);
                assertThat(tx.<Long>execute(s -> joins.countPending(community))).isZero();
                long active=tx.<Long>execute(s -> memberships.countActive(community));
                assertThat(tx.execute(s -> communities.findActiveById(community).orElseThrow()).getMemberCount()).isEqualTo((int)active);
            }finally{pool.shutdownNow();}
        }finally{
            jdbc.update("DELETE FROM platform_outbox_event WHERE aggregate_type='community' AND aggregate_id IN (?,?)",community,secondCommunity);
            jdbc.update("DELETE FROM communities_community WHERE id IN (?,?)",community,secondCommunity);
        }
    }
    private static int logCount(JdbcTemplate db,UUID target){
        return db.queryForObject("SELECT count(*) FROM communities_moderation_log WHERE target_id=? AND target_type='JOIN_REQUEST'",Integer.class,target);
    }
    private static int joinedEvents(JdbcTemplate db,UUID community,UUID applicant){
        return db.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE aggregate_id=? AND event_type=? AND payload->>'userId'=?",
                Integer.class,community,CommunityEvents.MemberJoined.TYPE,applicant.toString());
    }
    private static List<String> compete(ExecutorService pool,Runnable first,Runnable second)throws Exception{
        var go=new CountDownLatch(1);
        var a=pool.submit(() -> {go.await();return receipt(first);});
        var b=pool.submit(() -> {go.await();return receipt(second);});
        go.countDown();return List.of(a.get(20,TimeUnit.SECONDS),b.get(20,TimeUnit.SECONDS));
    }
    private static String receipt(Runnable task){
        try{task.run();return "OK";}catch(NexoraException e){return e.code().name();}
    }
    private static void assertCode(ErrorCode code,Runnable op){
        assertThatThrownBy(op::run).isInstanceOfSatisfying(NexoraException.class,e -> assertThat(e.code()).isEqualTo(code));
    }
    private record Fixture(UUID id,UUID applicant){}
    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
