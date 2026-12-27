package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.api.CommunityView;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.CurrentRoleAuthorityService;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.testing.PropertiesFixture;
import com.nexora.platform.error.ErrorCode;
import com.nexora.communities.infrastructure.*;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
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

/** Current own live community keyset and membership recheck on disposable PostgreSQL. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityMinePageDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void allCurrentLiveOwnMembershipsContinueAcrossExactTiesBeyondFifty(){
        try(var f=new Fixture()){
            List<UUID> expected=new ArrayList<>();
            for(int i=1;i<=55;i++){
                UUID id=f.seed(i,i==2?CommunityVisibility.PRIVATE:CommunityVisibility.PUBLIC,true,false,false);
                expected.addFirst(id);
            }
            f.seed(56,CommunityVisibility.PRIVATE,false,false,false);
            f.seed(57,CommunityVisibility.PUBLIC,true,true,false);
            f.seed(58,CommunityVisibility.PUBLIC,true,false,true);
            var first=f.mine(f.owner,50,null);
            assertThat(first.items()).extracting(CommunityView::id).containsExactlyElementsOf(expected.subList(0,50));
            assertThat(first.nextCursor()).isNotBlank();assertThat(first.totalCount()).isNull();
            var second=f.mine(f.owner,50,first.nextCursor());
            assertThat(second.items()).extracting(CommunityView::id).containsExactlyElementsOf(expected.subList(50,55));
            assertThat(second.nextCursor()).isNull();assertThat(second.totalCount()).isNull();
            assertThat(second.items()).allSatisfy(row->{assertThat(row.viewerRole()).isEqualTo(CommunityRole.MEMBER);
                assertThat(row.viewerRequestPending()).isFalse();assertThat(row.canRead()).isTrue();});
            assertThat(second.items()).anySatisfy(row->assertThat(row.visibility()).isEqualTo(CommunityVisibility.PRIVATE));
            assertThatThrownBy(()->f.mine(f.other,50,first.nextCursor())).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
        }
    }

    @Test void currentOwnOwnerAndModeratorAndPrivateMembershipAreVisible(){
        try(var f=new Fixture()){
            UUID privateGroup=f.seed(1,CommunityVisibility.PRIVATE,true,false,false);
            UUID modGroup=f.seed(2,CommunityVisibility.RESTRICTED,true,false,false);
            f.jdbc.update("UPDATE communities_membership SET community_role='MODERATOR' WHERE community_id=? AND user_id=?",modGroup,f.owner.userId());
            UUID owned=f.community();
            var rows=f.mine(f.owner,50,null).items();
            assertThat(rows).extracting(CommunityView::id).containsExactlyInAnyOrder(privateGroup,modGroup,owned);
            assertThat(rows.stream().filter(row->row.id().equals(owned)).findFirst().orElseThrow().viewerRole()).isEqualTo(CommunityRole.OWNER);
            assertThat(rows.stream().filter(row->row.id().equals(modGroup)).findFirst().orElseThrow().viewerRole()).isEqualTo(CommunityRole.MODERATOR);
            assertThat(rows.stream().filter(row->row.id().equals(privateGroup)).findFirst().orElseThrow().canRead()).isTrue();
        }
    }

    @Test void currentLeaveDuringProjectionDoesNotReturnStaleOwnRowOrCursor() throws Exception{
        try(var f=new Fixture();var pool=Executors.newSingleThreadExecutor()){
            UUID low=f.seed(1,CommunityVisibility.PUBLIC,true,false,false);
            UUID high=f.seed(2,CommunityVisibility.PRIVATE,true,false,false);
            var projected=new CountDownLatch(1);var release=new CountDownLatch(1);
            doAnswer(call->{Object result=call.callRealMethod();projected.countDown();await(release);return result;})
                    .when(f.projector).projectAll(eq(f.owner),anyList());
            var read=pool.submit(()->f.mine(f.owner,1,null));
            try{
                assertThat(projected.await(20,TimeUnit.SECONDS)).isTrue();
                f.jdbc.update("UPDATE communities_membership SET status='LEFT',left_at=? WHERE community_id=? AND user_id=?",
                        java.sql.Timestamp.from(NOW.plusSeconds(1)),high,f.owner.userId());
                release.countDown();
                assertThatThrownBy(()->read.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE)));
                var refreshed=f.mine(f.owner,1,null);
                assertThat(refreshed.items()).extracting(CommunityView::id).containsExactly(low);
                assertThat(refreshed.nextCursor()).isNull();
            }finally{release.countDown();}
        }
    }

    @Test void closedAndPendingOnlyCommunitiesNeverBecomeMembershipResults(){
        try(var f=new Fixture()){
            f.seed(1,CommunityVisibility.PUBLIC,true,false,true);
            f.seed(2,CommunityVisibility.PRIVATE,false,false,false);
            f.seed(3,CommunityVisibility.RESTRICTED,true,true,false);
            var page=f.mine(f.owner,50,null);
            assertThat(page.items()).isEmpty();assertThat(page.nextCursor()).isNull();assertThat(page.totalCount()).isNull();
        }
    }

    private static void await(CountDownLatch gate) {
        try {
            if (!gate.await(20, TimeUnit.SECONDS)) throw new AssertionError("gate timed out");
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
        final NexoraPrincipal owner = principal(UUID.randomUUID());
        final NexoraPrincipal other = principal(UUID.randomUUID());
        final List<UUID> ids = new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final CommunityAuthority authority;
        final CommunityService service;
        final CommunityProjector projector;
        final long prefixId=UUID.randomUUID().getMostSignificantBits();
        final String prefix="fixture-"+UUID.randomUUID();

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(BanEntity.class).addAnnotatedClass(JoinRequestEntity.class)
                    .addAnnotatedClass(RuleEntity.class).addAnnotatedClass(AnnouncementEntity.class)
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
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            authority = spy(new CommunityAuthority(communities, memberships, factory.getRepository(BanRepository.class), clock));
            var logs = factory.getRepository(ModerationLogRepository.class);
            var props=PropertiesFixture.defaults();
            var accounts=mock(AccountDirectory.class);
            projector=spy(new CommunityProjector(memberships,factory.getRepository(JoinRequestRepository.class),
                    factory.getRepository(BanRepository.class),accounts,clock));
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            service=new CommunityService(communities,memberships,authority,projector,
                    new CommunityModerationLog(logs,clock),mock(RateLimiter.class),events,
                    new SignedCursor(props,clock),props,clock,new CurrentRoleAuthorityService(jdbc,clock));
        }

        UUID community() {
            UUID id = UUID.randomUUID();
            ids.add(id);
            tx.executeWithoutResult(s -> {
                communities.saveAndFlush(CommunityEntity.create(id, "fixture-" + id, "Fixture", null,
                        CommunityVisibility.PUBLIC, null, owner.userId(), false, false, true, NOW));
                memberships.save(MembershipEntity.owner(id, owner.userId(), NOW));
            });
            return id;
        }

        UUID seed(long sequence,CommunityVisibility visibility,boolean active,boolean left,boolean closed){
            UUID id=new UUID(prefixId,sequence);
            tx.executeWithoutResult(s->{
                var community=CommunityEntity.create(id,"fixture-"+id,"Synthetic community",null,
                        visibility,null,other.userId(),false,false,true,NOW);
                communities.saveAndFlush(community);
                memberships.save(MembershipEntity.owner(id,other.userId(),NOW));
                if(active){
                    var member=MembershipEntity.member(id,owner.userId(),NOW);
                    if(left)member.leave(NOW.plusSeconds(1));
                    memberships.save(member);
                }
                if(closed){community.softDelete(NOW.plusSeconds(1));communities.save(community);}
            });
            if(!active)jdbc.update("INSERT INTO communities_join_request(id,community_id,user_id,state,created_at) VALUES (?,?,?,'PENDING',?)",
                    UUID.randomUUID(),id,owner.userId(),java.sql.Timestamp.from(NOW));
            return id;
        }
        Page<CommunityView> mine(NexoraPrincipal actor,int limit,String cursor){
            return tx.execute(s->service.mine(actor,limit,cursor));
        }

        @Override public void close() {
            for(NexoraPrincipal actor:List.of(owner,other)){
                var created=jdbc.queryForList("SELECT id FROM communities_community WHERE owner_id=?",UUID.class,actor.userId());
                for(UUID id:created){
                    jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'communityId'=?",id.toString());
                    jdbc.update("DELETE FROM communities_community WHERE id=?",id);
                }
            }
            emf.close();
        }
    }
}
