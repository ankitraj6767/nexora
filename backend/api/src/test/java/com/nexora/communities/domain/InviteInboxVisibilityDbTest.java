package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityInviteView;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.domain.PrivacyDecisionServiceImpl;
import com.nexora.privacy.domain.PrivacySettingsCodec;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.privacy.infrastructure.PrivacySettingsRepository;
import com.nexora.socialgraph.domain.BlockEntity;
import com.nexora.socialgraph.domain.SocialGraphService;
import com.nexora.socialgraph.infrastructure.*;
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

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Real community/invitation/ban and bidirectional block rows in disposable PostgreSQL. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class InviteInboxVisibilityDbTest {
    @Test void exactOwnerTrayAndBadgeWithholdUnavailableCandidatesAndBoundHiddenScan() {
        var ds=ThrowawayPostgres.dataSource();var jdbc=new JdbcTemplate(ds);
        var cfg=new Configuration().addAnnotatedClass(CommunityEntity.class).addAnnotatedClass(InviteEntity.class)
                .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(JoinRequestEntity.class)
                .addAnnotatedClass(BanEntity.class).addAnnotatedClass(BlockEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
        UUID viewer=UUID.randomUUID(),owner=UUID.randomUUID(),active=UUID.randomUUID(),blockedOut=UUID.randomUUID(),
                blockedIn=UUID.randomUUID(),inactive=UUID.randomUUID(),missing=UUID.randomUUID(),foreign=UUID.randomUUID();
        String prefix="inv-"+owner.toString().substring(0,12)+"-";
        Instant now=Instant.parse("2026-12-01T10:00:00.123456Z");var clock=Clock.fixed(now,ZoneOffset.UTC);
        UUID visiblePrivate=UUID.randomUUID(),expiredBan=UUID.randomUUID(),closed=UUID.randomUUID(),quarantined=UUID.randomUUID(),
                banned=UUID.randomUUID(),blockedOne=UUID.randomUUID(),inactiveOne=UUID.randomUUID(),missingOne=UUID.randomUUID(),foreignOne=UUID.randomUUID();
        try(EntityManagerFactory emf=cfg.buildSessionFactory()) {
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            var tx=new TransactionTemplate(manager);var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);var communities=factory.getRepository(CommunityRepository.class);
            var invites=factory.getRepository(InviteRepository.class);var memberships=factory.getRepository(MembershipRepository.class);
            var joins=factory.getRepository(JoinRequestRepository.class);var bans=factory.getRepository(BanRepository.class);
            var blocks=factory.getRepository(BlockRepository.class);
            var graph=new SocialGraphService(blocks,mock(FollowRepository.class),mock(FriendshipRepository.class),mock(CloseFriendRepository.class),
                    mock(RestrictRepository.class),mock(MuteRepository.class),mock(FriendRequestRepository.class),clock,mock(GraphCounterStore.class));
            var accounts=mock(AccountDirectory.class);Map<UUID,AccountDirectory.Account> byId=new HashMap<>();
            for(UUID id:List.of(active,blockedOut,blockedIn,owner,viewer,foreign))byId.put(id,account(id,NexoraPrincipal.AccountState.ACTIVE));
            byId.put(inactive,account(inactive,NexoraPrincipal.AccountState.SUSPENDED));
            when(accounts.findAllById(any())).thenAnswer(call -> {
                Collection<UUID> ids=call.getArgument(0);return ids.stream().distinct().map(byId::get).filter(Objects::nonNull).toList();});
            var privacy=new PrivacyDecisionServiceImpl(graph,accounts,mock(PrivacySettingsRepository.class),mock(PrivacySettingsCodec.class),new VisibilityEvaluator());
            var projector=new CommunityProjector(memberships,joins,bans,accounts,clock);
            var service=new InviteService(invites,communities,memberships,new CommunityAuthority(communities,memberships,bans,clock),
                    projector,mock(MembershipService.class),privacy,accounts,mock(DomainEventPublisher.class),clock);
            tx.executeWithoutResult(s -> {
                for(UUID id:List.of(visiblePrivate,expiredBan,closed,quarantined,banned,blockedOne,inactiveOne,missingOne,foreignOne)) {
                    var c=CommunityEntity.create(id,prefix+id.toString().substring(0,8),"Fixture "+id,null,
                            CommunityVisibility.PRIVATE,null,owner,false,false,true,now.minusSeconds(10));
                    if(id.equals(closed))c.softDelete(now.minusSeconds(1));
                    if(id.equals(quarantined))c.quarantine(now.minusSeconds(1),UUID.randomUUID());
                    em.persist(c);
                }
                em.flush();
                em.persist(InviteEntity.pending(UUID.randomUUID(),visiblePrivate,active,viewer,now.minusSeconds(1)));
                em.persist(InviteEntity.pending(UUID.randomUUID(),expiredBan,active,viewer,now.minusSeconds(2)));
                em.persist(InviteEntity.pending(UUID.randomUUID(),closed,active,viewer,now));
                em.persist(InviteEntity.pending(UUID.randomUUID(),quarantined,active,viewer,now));
                em.persist(InviteEntity.pending(UUID.randomUUID(),banned,active,viewer,now));
                em.persist(InviteEntity.pending(UUID.randomUUID(),blockedOne,blockedIn,viewer,now));
                em.persist(InviteEntity.pending(UUID.randomUUID(),inactiveOne,inactive,viewer,now));
                em.persist(InviteEntity.pending(UUID.randomUUID(),missingOne,missing,viewer,now));
                em.persist(InviteEntity.pending(UUID.randomUUID(),foreignOne,active,foreign,now));
                em.persist(BanEntity.of(banned,viewer,"fixture",owner,now.minusSeconds(1),null));
                em.persist(BanEntity.of(expiredBan,viewer,"fixture expired",owner,now.minusSeconds(10),now));
                em.persist(new BlockEntity(UUID.randomUUID(),viewer,blockedOut,now));
                em.persist(new BlockEntity(UUID.randomUUID(),blockedIn,viewer,now));
            });
            // More than one same-time candidate batch is hidden; the real keyset must reach the older visible rows.
            seedHidden(jdbc,prefix+"first-",owner,blockedOut,viewer,now,105);
            var actor=principal(viewer);
            assertThat(tx.<Optional<MembershipEntity>>execute(s->memberships.findActive(visiblePrivate,viewer))).isEmpty();
            assertThat(tx.<List<CommunityInviteView>>execute(s->service.inbox(actor,1))).extracting(CommunityInviteView::communityId).containsExactly(visiblePrivate);
            var visible=tx.execute(s->service.inbox(actor,50));
            assertThat(visible).extracting(CommunityInviteView::communityId).containsExactly(visiblePrivate,expiredBan);
            assertThat(visible).extracting(CommunityInviteView::inviterId).containsOnly(active);
            assertThat(tx.<Long>execute(s->service.pendingCount(actor))).isEqualTo(2L);
            assertThat(tx.<List<CommunityInviteView>>execute(s->service.inbox(principal(foreign),50))).extracting(CommunityInviteView::communityId).containsExactly(foreignOne);
            assertThat(tx.<Long>execute(s->service.pendingCount(principal(foreign)))).isEqualTo(1L);
            tx.executeWithoutResult(s->blocks.delete(blockedIn,viewer));
            assertThat(tx.<Long>execute(s->service.pendingCount(actor))).isEqualTo(3L);
            assertThat(tx.<List<CommunityInviteView>>execute(s->service.inbox(actor,50))).extracting(CommunityInviteView::communityId).contains(blockedOne);
            // A cap-dominated exact count/short tray must explicitly be unavailable, never use raw or guessed totals.
            seedHidden(jdbc,prefix+"overflow-",owner,blockedOut,viewer,now.plusSeconds(1),1001);
            assertCode(ErrorCode.DEPENDENCY_UNAVAILABLE,()->tx.execute(s->service.pendingCount(actor)));
            assertCode(ErrorCode.DEPENDENCY_UNAVAILABLE,()->tx.execute(s->service.inbox(actor,50)));
            jdbc.update("DELETE FROM communities_community WHERE owner_id=? AND slug LIKE ?",owner,prefix+"overflow-%");
            seedHidden(jdbc,prefix+"closed-cap-",owner,active,viewer,now.plusSeconds(2),1001);
            jdbc.update("UPDATE communities_community SET deleted_at=? WHERE owner_id=? AND slug LIKE ?",
                    now.atOffset(ZoneOffset.UTC),owner,prefix+"closed-cap-%");
            assertCode(ErrorCode.DEPENDENCY_UNAVAILABLE,()->tx.execute(s->service.pendingCount(actor)));
            assertCode(ErrorCode.DEPENDENCY_UNAVAILABLE,()->tx.execute(s->service.inbox(actor,50)));
        }finally{
            jdbc.update("DELETE FROM socialgraph_block WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)",
                    viewer,blockedOut,blockedIn,viewer);
            jdbc.update("DELETE FROM communities_community WHERE owner_id=? AND slug LIKE ?",owner,prefix+"%");
        }
    }
    private static void seedHidden(JdbcTemplate jdbc,String prefix,UUID owner,UUID inviter,UUID viewer,Instant at,int amount) {
        jdbc.update("""
                WITH added AS (INSERT INTO communities_community(id,slug,name,visibility,owner_id)
                    SELECT gen_random_uuid(), ? || n::text, 'Hidden fixture', 'PRIVATE', ? FROM generate_series(1,?) n
                    RETURNING id)
                INSERT INTO communities_invite(id,community_id,inviter_id,invitee_id,created_at)
                    SELECT gen_random_uuid(),id,?,?,? FROM added
                """,prefix,owner,amount,inviter,viewer,at.atOffset(ZoneOffset.UTC));
    }
    private static AccountDirectory.Account account(UUID id,NexoraPrincipal.AccountState state) {
        return new AccountDirectory.Account(id,"fixture","Fixture",state,NexoraPrincipal.AgeBand.ADULT_18_PLUS,"en","UTC","ROW",null,false,false);
    }
    private static NexoraPrincipal principal(UUID user){return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),
            NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");}
    private static void assertCode(ErrorCode code,Runnable op){assertThatThrownBy(op::run).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(code));}
}
