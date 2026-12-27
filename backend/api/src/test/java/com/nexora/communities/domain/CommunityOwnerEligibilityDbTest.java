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

/** Synthetic current account eligibility for manual community owner handoff. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityOwnerEligibilityDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void suspendedAccountWithActiveMembershipCannotBecomeOwner(){
        try(var f=new Fixture()){
            UUID community=f.community();f.member(community,CommunityRole.MEMBER);f.targetAccount("SUSPENDED");
            assertThatThrownBy(()->f.transfer(community)).isInstanceOfSatisfying(NexoraException.class,CommunityOwnerEligibilityDbTest::notEligible);
            assertThat(f.currentOwner(community)).isEqualTo(f.owner.userId());
            assertThat(f.role(community,f.other)).isEqualTo("MEMBER");assertThat(f.transfers(community)).isZero();
        }
    }

    @Test void deactivatedAccountWithActiveModeratorMembershipCannotBecomeOwner(){
        try(var f=new Fixture()){
            UUID community=f.community();f.member(community,CommunityRole.MODERATOR);f.targetAccount("DEACTIVATED");
            assertThatThrownBy(()->f.transfer(community)).isInstanceOfSatisfying(NexoraException.class,CommunityOwnerEligibilityDbTest::notEligible);
            assertThat(f.currentOwner(community)).isEqualTo(f.owner.userId());assertThat(f.transfers(community)).isZero();
        }
    }

    @Test void unresolvedAccountWithActiveMembershipCannotBecomeOwner(){
        try(var f=new Fixture()){
            UUID community=f.community();f.member(community,CommunityRole.MEMBER);
            assertThatThrownBy(()->f.transfer(community)).isInstanceOfSatisfying(NexoraException.class,CommunityOwnerEligibilityDbTest::notEligible);
            assertThat(f.currentOwner(community)).isEqualTo(f.owner.userId());assertThat(f.transfers(community)).isZero();
        }
    }

    @Test void activeOrdinaryMemberAndModeratorRemainValidHeirs(){
        for(var role:List.of(CommunityRole.MEMBER,CommunityRole.MODERATOR)){
            try(var f=new Fixture()){
                UUID community=f.community();f.member(community,role);f.targetAccount("ACTIVE");
                var receipt=f.transfer(community);
                assertThat(receipt.ownerId()).isEqualTo(f.other.userId());assertThat(receipt.viewerRole()).isEqualTo(CommunityRole.MODERATOR);
                assertThat(f.currentOwner(community)).isEqualTo(f.other.userId());
                assertThat(f.role(community,f.other)).isEqualTo("OWNER");assertThat(f.role(community,f.owner)).isEqualTo("MODERATOR");
                assertThat(f.transfers(community)).isOne();
            }
        }
    }

    @Test void targetStateTransitionWinningBeforeTransferRefusesCurrentHeir() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID community=f.community();f.member(community,CommunityRole.MEMBER);f.targetAccount("ACTIVE");
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.executeWithoutResult(s->{
                assertThat(f.jdbc.update("UPDATE identity_user SET state='SUSPENDED' WHERE id=?",f.other.userId())).isOne();
                held.countDown();await(release);
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.transfer(community));
                try{b.get(750,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){/* wait */}
                release.countDown();a.get(30,TimeUnit.SECONDS);
                assertThatThrownBy(()->b.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class,CommunityOwnerEligibilityDbTest::notEligible));
                assertThat(f.currentOwner(community)).isEqualTo(f.owner.userId());assertThat(f.transfers(community)).isZero();
            }finally{release.countDown();}
        }
    }

    @Test void transferFirstRetainsCurrentActiveProofUntilCommit() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID community=f.community();f.member(community,CommunityRole.MEMBER);f.targetAccount("ACTIVE");
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.transferOwnership(f.owner,community,f.other.userId());
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.tx.execute(s->f.jdbc.update("UPDATE identity_user SET state='SUSPENDED' WHERE id=?",f.other.userId())));
                assertThatThrownBy(()->b.get(750,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();assertThat(a.get(30,TimeUnit.SECONDS).ownerId()).isEqualTo(f.other.userId());
                assertThat(b.get(30,TimeUnit.SECONDS)).isOne();assertThat(f.transfers(community)).isOne();
            }finally{release.countDown();}
        }
    }

    private static void notEligible(NexoraException error){
        assertThat(error.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
        assertThat(error.details()).anySatisfy(d->{assertThat(d.field()).isEqualTo("newOwnerId");assertThat(d.code()).isEqualTo("OWNER_NOT_ELIGIBLE");});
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
            var projector=new CommunityProjector(memberships,factory.getRepository(JoinRequestRepository.class),
                    factory.getRepository(BanRepository.class),accounts,clock);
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

        void member(UUID community,CommunityRole role){
            tx.executeWithoutResult(s->{
                var row=MembershipEntity.member(community,other.userId(),NOW);
                row.assignRole(role);memberships.save(row);
            });
        }
        void targetAccount(String state){
            String handle="cf"+other.userId().toString().replace("-","").substring(0,19);
            jdbc.update("INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region,account_type) VALUES (?,?,?,?,?,'ADULT_18_PLUS','ROW','PERSONAL')",
                    other.userId(),handle,handle,"Synthetic heir",state);
            jdbc.update("INSERT INTO identity_user_role(id,user_id,role,granted_at) VALUES (?,?, 'USER',?)",
                    UUID.randomUUID(),other.userId(),java.sql.Timestamp.from(NOW.minusSeconds(1)));
        }
        CommunityView transfer(UUID community){return tx.execute(s->service.transferOwnership(owner,community,other.userId()));}
        UUID currentOwner(UUID community){return jdbc.queryForObject("SELECT owner_id FROM communities_community WHERE id=?",UUID.class,community);}
        String role(UUID community,NexoraPrincipal actor){
            return jdbc.queryForObject("SELECT community_role FROM communities_membership WHERE community_id=? AND user_id=?",String.class,community,actor.userId());
        }
        int transfers(UUID community){
            return jdbc.queryForObject("SELECT count(*) FROM communities_moderation_log WHERE community_id=? AND action='OWNERSHIP_TRANSFERRED'",Integer.class,community);
        }

        @Override public void close() {
            for(NexoraPrincipal actor:List.of(owner,other)){
                var created=jdbc.queryForList("SELECT id FROM communities_community WHERE owner_id=?",UUID.class,actor.userId());
                for(UUID id:created){
                    jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'communityId'=?",id.toString());
                    jdbc.update("DELETE FROM communities_community WHERE id=?",id);
                }
            }
            jdbc.update("DELETE FROM identity_user_role WHERE user_id=?",other.userId());
            jdbc.update("DELETE FROM identity_user WHERE id=?",other.userId());
            emf.close();
        }
    }
}
