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

/** Synthetic current owner creation cap and exact transactional founder receipts. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityCreateCapDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void sameOwnerAtCapOnlyOneDistinctSlugCommits() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            for(int i=0;i<19;i++)f.community();
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.create(f.owner,f.command("first"));
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.create(f.owner,"second"));
                try{b.get(750,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){/* wait */}
                release.countDown();var result=a.get(30,TimeUnit.SECONDS);
                assertThat(result.ownerId()).isEqualTo(f.owner.userId());
                assertThat(result.viewerRole()).isEqualTo(CommunityRole.OWNER);
                assertThatThrownBy(()->b.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.CONFLICT)));
                assertThat(f.count(f.owner)).isEqualTo(20);
                assertThat(f.founders(f.owner)).isEqualTo(20);
                assertThat(f.events(f.owner,"communities.CommunityCreated")).isOne();
                assertThat(f.events(f.owner,"communities.MemberJoined")).isOne();
            }finally{release.countDown();}
        }
    }

    @Test void twoOwnerAccountsHaveIndependentCapsAndValidFounderReceipts(){
        try(var f=new Fixture()){
            for(int i=0;i<20;i++)f.community();
            assertThatThrownBy(()->f.create(f.owner,"excess")).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
            var created=f.create(f.other,"different");
            assertThat(created.ownerId()).isEqualTo(f.other.userId());assertThat(created.memberCount()).isOne();
            assertThat(created.viewerRole()).isEqualTo(CommunityRole.OWNER);
            assertThat(f.count(f.owner)).isEqualTo(20);assertThat(f.count(f.other)).isOne();
            assertThat(f.founders(f.other)).isOne();
            assertThat(f.events(f.other,"communities.CommunityCreated")).isOne();
            assertThat(f.events(f.owner,"communities.CommunityCreated")).isZero();
        }
    }

    @Test void closeReleasesOnlyLiveCapButNeverTheSlug(){
        try(var f=new Fixture()){
            var closed=f.create(f.owner,"initial");
            for(int i=0;i<19;i++)f.community();
            f.tx.executeWithoutResult(s->f.service.close(f.owner,closed.id()));
            assertThat(f.count(f.owner)).isEqualTo(19);
            assertThatThrownBy(()->f.create(f.owner,"initial")).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.SLUG_TAKEN));
            assertThat(f.create(f.owner,"fresh").memberCount()).isOne();assertThat(f.count(f.owner)).isEqualTo(20);
        }
    }

    @Test void distinctSlugsBelowCapBothCommitExactlyOneFounderAndEvents() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var start=new CountDownLatch(1);
            var a=pool.submit(()->{await(start);return f.create(f.owner,"one");});
            var b=pool.submit(()->{await(start);return f.create(f.owner,"two");});
            start.countDown();assertThat(a.get(30,TimeUnit.SECONDS).ownerId()).isEqualTo(f.owner.userId());
            assertThat(b.get(30,TimeUnit.SECONDS).ownerId()).isEqualTo(f.owner.userId());
            assertThat(f.count(f.owner)).isEqualTo(2);assertThat(f.founders(f.owner)).isEqualTo(2);
            assertThat(f.events(f.owner,"communities.CommunityCreated")).isEqualTo(2);
            assertThat(f.events(f.owner,"communities.MemberJoined")).isEqualTo(2);
        }
    }

    @Test void heldCreationForOneOwnerDoesNotBlockAnotherOwner() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.create(f.owner,f.command("first-owner"));
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.create(f.other,"other-owner"));
                assertThat(b.get(15,TimeUnit.SECONDS).ownerId()).isEqualTo(f.other.userId());
                release.countDown();assertThat(a.get(30,TimeUnit.SECONDS).ownerId()).isEqualTo(f.owner.userId());
                assertThat(f.count(f.owner)).isOne();assertThat(f.count(f.other)).isOne();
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

        CommunityService.CreateCommand command(String slug){
            return new CommunityService.CreateCommand(prefix+"-"+slug,"Synthetic community",null,
                    CommunityVisibility.PUBLIC,null,false,false,true);
        }
        CommunityView create(NexoraPrincipal actor,String slug){return tx.execute(s->service.create(actor,command(slug)));}
        int count(NexoraPrincipal actor){
            return jdbc.queryForObject("SELECT count(*) FROM communities_community WHERE owner_id=? AND deleted_at IS NULL",Integer.class,actor.userId());
        }
        int founders(NexoraPrincipal actor){
            return jdbc.queryForObject("SELECT count(*) FROM communities_membership m JOIN communities_community c ON c.id=m.community_id WHERE c.owner_id=? AND m.user_id=c.owner_id AND m.community_role='OWNER' AND c.deleted_at IS NULL",Integer.class,actor.userId());
        }
        int events(NexoraPrincipal actor,String type){
            return jdbc.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE event_type=? AND (payload->>'ownerId'=? OR payload->>'userId'=?)",Integer.class,type,actor.userId().toString(),actor.userId().toString());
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
