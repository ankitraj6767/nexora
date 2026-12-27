package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.api.CommunityAnnouncementView;
import com.nexora.identity.api.AccountDirectory;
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

/** Synthetic announcement cap and current moderator authority with actual PostgreSQL transactions. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityAnnouncementWriteDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void ordinaryCreateRemoveAndIndependentCommunity(){
        try(var f=new Fixture()){
            UUID c=f.community(),other=f.community();
            var a=f.add(f.owner,c,"  First fixture  ");
            assertThat(a.communityId()).isEqualTo(c);assertThat(a.createdBy()).isEqualTo(f.owner.userId());
            assertThat(a.body()).isEqualTo("First fixture");assertThat(a.pinnedUntil()).isNull();
            assertThat(f.count(c)).isOne();assertThat(f.logCount(c,"ANNOUNCEMENT_POSTED")).isOne();
            f.add(f.owner,other,"Other fixture");
            assertThatThrownBy(()->f.remove(f.owner,other,a.id())).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));
            f.remove(f.owner,c,a.id());assertThat(f.count(c)).isZero();assertThat(f.count(other)).isOne();
            assertThat(f.logCount(c,"ANNOUNCEMENT_REMOVED")).isOne();
        }
    }

    @Test void distinctCurrentModeratorsAtCapCommitOnlyOneAdditionalAnnouncement() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID c=f.community();NexoraPrincipal mod=f.moderator(c);
            for(int i=0;i<19;i++)f.add(f.owner,c,"Fixture "+i);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.announce(f.owner,c,"First contender",null);
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.add(mod,c,"Second contender"));
                try{b.get(750,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){/* wait */}
                release.countDown();assertThat(a.get(30,TimeUnit.SECONDS)).isNotNull();
                assertThatThrownBy(()->b.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.VALIDATION_FAILED)));
                assertThat(f.count(c)).isEqualTo(20);assertThat(f.logCount(c,"ANNOUNCEMENT_POSTED")).isEqualTo(20);
            }finally{release.countDown();}
        }
    }

    @Test void currentRevocationBeforeCreateRefusesStaleModerator() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID c=f.community();NexoraPrincipal mod=f.moderator(c);
            var loaded=new CountDownLatch(1);var release=new CountDownLatch(1);
            doAnswer(call->{Object result=call.callRealMethod();loaded.countDown();await(release);return result;})
                    .when(f.authority).requireModerator(eq(mod),eq(c));
            var a=pool.submit(()->f.add(mod,c,"Stale fixture"));
            try{
                assertThat(loaded.await(20,TimeUnit.SECONDS)).isTrue();
                f.revoke(c,mod);release.countDown();
                assertThatThrownBy(()->a.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOf(NexoraException.class));
                assertThat(f.count(c)).isZero();assertThat(f.logCount(c,"ANNOUNCEMENT_POSTED")).isZero();
            }finally{release.countDown();}
        }
    }

    @Test void currentRevocationBeforeRemovePreservesAnnouncement() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID c=f.community();NexoraPrincipal mod=f.moderator(c);UUID id=f.add(f.owner,c,"Fixture").id();
            var loaded=new CountDownLatch(1);var release=new CountDownLatch(1);
            doAnswer(call->{Object result=call.callRealMethod();loaded.countDown();await(release);return result;})
                    .when(f.authority).requireModerator(eq(mod),eq(c));
            var a=pool.submit(()->f.remove(mod,c,id));
            try{
                assertThat(loaded.await(20,TimeUnit.SECONDS)).isTrue();
                f.revoke(c,mod);release.countDown();
                assertThatThrownBy(()->a.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOf(NexoraException.class));
                assertThat(f.count(c)).isOne();assertThat(f.logCount(c,"ANNOUNCEMENT_REMOVED")).isZero();
            }finally{release.countDown();}
        }
    }

    @Test void duplicateRemovalHasOneDurableLogAndCurrentNotFound() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID c=f.community();NexoraPrincipal mod=f.moderator(c);UUID id=f.add(f.owner,c,"Fixture").id();
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.executeWithoutResult(s->{
                f.service.removeAnnouncement(f.owner,c,id);held.countDown();await(release);
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.remove(mod,c,id));
                // The initial no-lock baseline may complete with a stale-row error or wait on the delete.
                try{b.get(750,TimeUnit.MILLISECONDS);}catch(TimeoutException|ExecutionException expected){/* verify below */}
                release.countDown();a.get(30,TimeUnit.SECONDS);
                assertThatThrownBy(()->b.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.NOT_FOUND)));
                assertThat(f.count(c)).isZero();assertThat(f.logCount(c,"ANNOUNCEMENT_REMOVED")).isOne();
            }finally{release.countDown();}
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
        final List<UUID> ids = new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final CommunityAuthority authority;
        final CommunityContentService service;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(BanEntity.class).addAnnotatedClass(JoinRequestEntity.class)
                    .addAnnotatedClass(RuleEntity.class).addAnnotatedClass(AnnouncementEntity.class)
                    .addAnnotatedClass(ModerationLogEntity.class);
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
            service = new CommunityContentService(factory.getRepository(RuleRepository.class),
                    factory.getRepository(AnnouncementRepository.class), logs, authority,
                    new CommunityProjector(memberships, factory.getRepository(JoinRequestRepository.class),
                            factory.getRepository(BanRepository.class), mock(AccountDirectory.class), clock),
                    new CommunityModerationLog(logs, clock),
                    mock(PrivacyDecisionService.class), clock);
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

        NexoraPrincipal moderator(UUID c) {
            NexoraPrincipal actor = principal(UUID.randomUUID());
            tx.executeWithoutResult(s -> {
                var membership = MembershipEntity.member(c, actor.userId(), NOW);
                membership.assignRole(CommunityRole.MODERATOR);
                memberships.save(membership);
            });
            return actor;
        }

        CommunityAnnouncementView add(NexoraPrincipal actor, UUID c, String body) {
            return tx.execute(s -> service.announce(actor,c,body,null));
        }
        void remove(NexoraPrincipal actor,UUID c,UUID id){
            tx.executeWithoutResult(s->service.removeAnnouncement(actor,c,id));
        }
        void revoke(UUID c,NexoraPrincipal actor){
            jdbc.update("UPDATE communities_membership SET community_role='MEMBER' WHERE community_id=? AND user_id=?",c,actor.userId());
        }
        int count(UUID c){
            return jdbc.queryForObject("SELECT count(*) FROM communities_announcement WHERE community_id=?",Integer.class,c);
        }
        int logCount(UUID c,String action){
            return jdbc.queryForObject("SELECT count(*) FROM communities_moderation_log WHERE community_id=? AND action=?",Integer.class,c,action);
        }

        @Override public void close() {
            for (UUID id : ids) jdbc.update("DELETE FROM communities_community WHERE id=?", id);
            emf.close();
        }
    }
}
