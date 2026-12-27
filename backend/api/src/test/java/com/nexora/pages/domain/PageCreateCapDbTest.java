package com.nexora.pages.domain;

import com.nexora.identity.domain.CurrentRoleAuthorityService;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageState;
import com.nexora.pages.api.PageView;
import com.nexora.pages.infrastructure.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.api.ProfileSummaries;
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

/** Synthetic page creation ownership cap and exact private draft/founder receipts. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PageCreateCapDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void sameOwnerAtCapOnlyOneDistinctSlugCommits() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            for(int i=0;i<19;i++)f.seed(f.owner);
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
                assertThat(result.ownerUserId()).isEqualTo(f.owner.userId());
                assertThat(result.viewerRole()).isEqualTo(PageRole.ADMIN);
                assertThat(result.state()).isEqualTo(PageState.DRAFT);
                assertThatThrownBy(()->b.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.CONFLICT)));
                assertThat(f.count(f.owner)).isEqualTo(20);assertThat(f.founders(f.owner)).isEqualTo(20);
                assertThat(f.publications(f.owner)).isZero();
            }finally{release.countDown();}
        }
    }

    @Test void differentOwnersIndependentAndDraftReceiptsExact(){
        try(var f=new Fixture()){
            for(int i=0;i<20;i++)f.seed(f.owner);
            assertThatThrownBy(()->f.create(f.owner,"excess")).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
            var created=f.create(f.other,"other");
            assertThat(created.ownerUserId()).isEqualTo(f.other.userId());assertThat(created.viewerRole()).isEqualTo(PageRole.ADMIN);
            assertThat(created.state()).isEqualTo(PageState.DRAFT);assertThat(created.followerCount()).isZero();
            assertThat(created.canPublish()).isFalse();
            assertThat(f.count(f.owner)).isEqualTo(20);assertThat(f.count(f.other)).isOne();
            assertThat(f.founders(f.other)).isOne();assertThat(f.publications(f.other)).isZero();
        }
    }

    @Test void deleteReleasesLiveCapButKeepsSlug(){
        try(var f=new Fixture()){
            var deleted=f.create(f.owner,"initial");
            for(int i=0;i<19;i++)f.seed(f.owner);
            f.tx.executeWithoutResult(s->f.service.delete(f.owner,deleted.id()));
            assertThat(f.count(f.owner)).isEqualTo(19);
            assertThatThrownBy(()->f.create(f.owner,"initial")).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.SLUG_TAKEN));
            assertThat(f.create(f.owner,"fresh").state()).isEqualTo(PageState.DRAFT);assertThat(f.count(f.owner)).isEqualTo(20);
        }
    }

    @Test void distinctSlugsBelowCapBothCommitCurrentFounderRoles() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var start=new CountDownLatch(1);
            var a=pool.submit(()->{await(start);return f.create(f.owner,"one");});
            var b=pool.submit(()->{await(start);return f.create(f.owner,"two");});
            start.countDown();assertThat(a.get(30,TimeUnit.SECONDS).ownerUserId()).isEqualTo(f.owner.userId());
            assertThat(b.get(30,TimeUnit.SECONDS).ownerUserId()).isEqualTo(f.owner.userId());
            assertThat(f.count(f.owner)).isEqualTo(2);assertThat(f.founders(f.owner)).isEqualTo(2);
            assertThat(f.publications(f.owner)).isZero();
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
                assertThat(b.get(15,TimeUnit.SECONDS).ownerUserId()).isEqualTo(f.other.userId());
                release.countDown();assertThat(a.get(30,TimeUnit.SECONDS).ownerUserId()).isEqualTo(f.owner.userId());
                assertThat(f.count(f.owner)).isOne();assertThat(f.count(f.other)).isOne();
            }finally{release.countDown();}
        }
    }

    private static void await(CountDownLatch gate){
        try{if(!gate.await(25,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }

    private static NexoraPrincipal principal(){
        return new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(com.nexora.platform.security.Role.CREATOR),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable{
        final NexoraPrincipal owner=principal(),other=principal();
        final String prefix="fixture-"+UUID.randomUUID();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PageService service;
        final PageAuthority authority;
        final PageRepository pages;
        final PageRoleRepository roles;
        final RateLimiter rate=mock(RateLimiter.class);

        Fixture(){
            var ds=ThrowawayPostgres.dataSource();
            jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(PageEntity.class).addAnnotatedClass(PageRoleEntity.class)
                    .addAnnotatedClass(PageFollowerEntity.class).addAnnotatedClass(VerificationRequestEntity.class)
                    .addAnnotatedClass(OutboxEvent.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            pages=factory.getRepository(PageRepository.class);
            roles=factory.getRepository(PageRoleRepository.class);
            var followers=factory.getRepository(PageFollowerRepository.class);
            var verifications=factory.getRepository(VerificationRequestRepository.class);
            var props=PropertiesFixture.defaults();
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            authority=spy(new PageAuthority(pages,roles));
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            service=new PageService(pages,roles,followers,verifications,authority,
                    new PageProjector(roles,followers,mock(ProfileSummaries.class)),rate,events,
                    new SignedCursor(props,clock),props,new ObjectMapper(),clock,new CurrentRoleAuthorityService(jdbc,clock));
        }

        void seed(NexoraPrincipal actor){
            UUID id=UUID.randomUUID();
            tx.executeWithoutResult(s->{
                var row=PageEntity.create(id,"fixture-"+id,"Synthetic page","Creator",null,actor.userId(),NOW);
                pages.saveAndFlush(row);roles.save(PageRoleEntity.founder(id,actor.userId(),NOW));
            });
        }
        PageService.CreateCommand command(String slug){
            return new PageService.CreateCommand(prefix+"-"+slug,"Synthetic page","Creator",null);
        }
        PageView create(NexoraPrincipal actor,String slug){return tx.execute(s->service.create(actor,command(slug)));}
        int count(NexoraPrincipal actor){
            return jdbc.queryForObject("SELECT count(*) FROM pages_page WHERE owner_user_id=? AND deleted_at IS NULL",Integer.class,actor.userId());
        }
        int founders(NexoraPrincipal actor){
            return jdbc.queryForObject("SELECT count(*) FROM pages_role r JOIN pages_page p ON p.id=r.page_id WHERE p.owner_user_id=? AND r.user_id=p.owner_user_id AND r.role='ADMIN' AND p.deleted_at IS NULL",Integer.class,actor.userId());
        }
        int publications(NexoraPrincipal actor){
            return jdbc.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE event_type='pages.PagePublished' AND payload->>'ownerUserId'=?",Integer.class,actor.userId().toString());
        }
        @Override public void close(){
            for(NexoraPrincipal actor:List.of(owner,other)){
                var created=jdbc.queryForList("SELECT id FROM pages_page WHERE owner_user_id=?",UUID.class,actor.userId());
                for(UUID id:created){
                    jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'pageId'=?",id.toString());
                    jdbc.update("DELETE FROM pages_page WHERE id=?",id);
                }
            }
            emf.close();
        }
    }
}
