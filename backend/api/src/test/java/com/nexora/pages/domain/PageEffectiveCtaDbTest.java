package com.nexora.pages.domain;

import com.nexora.identity.domain.CurrentRoleAuthorityService;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageState;
import com.nexora.pages.api.PageView;
import com.nexora.pages.infrastructure.*;
import com.nexora.platform.PlatformConfiguration;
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

/** Synthetic real sparse contact edits, current CTA coupling and locked admin receipts. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PageEffectiveCtaDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");
    private static final String PHONE="+1 202 555 0100";
    private static final String EMAIL="fixture@example.test";

    @Test void removingPhoneWithoutChangingCallRejectsAndRollsBackOtherChanges(){
        try(var f=new Fixture()){
            f.update(f.owner,patch(null,null,PHONE,"CALL",null));
            assertThatThrownBy(()->f.update(f.owner,patch("Uncommitted name",null,"",null,null)))
                    .isInstanceOfSatisfying(NexoraException.class,n->assertField(n,"NEEDS_CONTACT_PHONE"));
            var fresh=f.get();
            assertThat(fresh.name()).isEqualTo("Synthetic page");
            assertThat(fresh.contactPhone()).isEqualTo(PHONE);
            assertThat(fresh.ctaType()).isEqualTo("CALL");
        }
    }

    @Test void removingEmailWithoutChangingEmailCtaRejectsAndKeepsContact(){
        try(var f=new Fixture()){
            f.update(f.owner,patch(null,EMAIL,null,"EMAIL",null));
            assertThatThrownBy(()->f.update(f.owner,patch(null,"",null,null,null)))
                    .isInstanceOfSatisfying(NexoraException.class,n->assertField(n,"NEEDS_CONTACT_EMAIL"));
            var fresh=f.get();
            assertThat(fresh.contactEmail()).isEqualTo(EMAIL);
            assertThat(fresh.ctaType()).isEqualTo("EMAIL");
        }
    }

    @Test void explicitClearPermitsContactRemoval(){
        try(var f=new Fixture()){
            f.update(f.owner,patch(null,null,PHONE,"CALL",null));
            var receipt=f.update(f.owner,patch(null,null,"","",null));
            assertThat(receipt.ctaType()).isNull();
            assertThat(receipt.contactPhone()).isNull();
            assertThat(f.get().ctaType()).isNull();
            assertThat(f.get().contactPhone()).isNull();
        }
    }

    @Test void explicitReplacementUsesMergedContactAndUnrelatedRemovalRemainsValid(){
        try(var f=new Fixture()){
            f.update(f.owner,patch(null,null,PHONE,"CALL",null));
            var receipt=f.update(f.owner,patch(null,EMAIL,"","EMAIL",null));
            assertThat(receipt.ctaType()).isEqualTo("EMAIL");
            assertThat(receipt.contactPhone()).isNull();
            assertThat(receipt.contactEmail()).isEqualTo(EMAIL);
            var updated=f.update(f.owner,patch("Renamed",null,PHONE,null,null));
            assertThat(updated.ctaType()).isEqualTo("EMAIL");
            assertThat(updated.contactPhone()).isEqualTo(PHONE);
            var removed=f.update(f.owner,patch(null,null,"",null,null));
            assertThat(removed.ctaType()).isEqualTo("EMAIL");
            assertThat(removed.contactEmail()).isEqualTo(EMAIL);
        }
    }

    @Test void concurrentNewCtaWinsBeforeSparseRemovalAndRequiresExplicitChoice() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.update(f.owner,patch(null,null,PHONE,null,null));
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.update(f.owner,f.page,patch(null,null,null,"CALL",null));
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->f.update(f.actor,patch(null,null,"",null,null)));
                assertThatThrownBy(()->second.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30,TimeUnit.SECONDS).ctaType()).isEqualTo("CALL");
                assertThatThrownBy(()->second.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class,n->assertField(n,"NEEDS_CONTACT_PHONE")));
                assertThat(f.get().contactPhone()).isEqualTo(PHONE);
                assertThat(f.get().ctaType()).isEqualTo("CALL");
            }finally{release.countDown();}
        }
    }

    @Test void currentRevokedAdminCannotClearContactAndCtaAfterWaiting() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.update(f.owner,patch(null,null,PHONE,"CALL",null));
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var revoke=pool.submit(()->f.tx.executeWithoutResult(s->{
                f.service.removeRole(f.owner,f.page,f.actor.userId());
                held.countDown();await(release);
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->f.update(f.actor,patch(null,null,"","",null)));
                assertThatThrownBy(()->second.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                revoke.get(30,TimeUnit.SECONDS);
                assertThatThrownBy(()->second.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.FORBIDDEN)));
                assertThat(f.get().contactPhone()).isEqualTo(PHONE);
                assertThat(f.get().ctaType()).isEqualTo("CALL");
            }finally{release.countDown();}
        }
    }
    private static void assertField(NexoraException n,String code){
        assertThat(n.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
        assertThat(n.details()).anySatisfy(d->{
            assertThat(d.field()).isEqualTo("ctaType");assertThat(d.code()).isEqualTo(code);
        });
    }
    private static PageService.UpdateCommand patch(String name,String email,String phone,String type,String url){
        return new PageService.UpdateCommand(name,null,null,email,phone,null,type,url,null,null,null);
    }

    private static void await(CountDownLatch gate){
        try{if(!gate.await(25,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }

    private static NexoraPrincipal principal(){
        return new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable{
        final UUID page=UUID.randomUUID();
        final NexoraPrincipal owner=principal(),actor=principal(),other=principal();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PageService service;
        final PageAuthority authority;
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
            var pages=factory.getRepository(PageRepository.class);
            var roles=factory.getRepository(PageRoleRepository.class);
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
            tx.executeWithoutResult(s->{
                var row=PageEntity.create(page,"fixture-"+page,"Synthetic page","Creator",null,owner.userId(),NOW);
                row.transitionTo(PageState.PUBLISHED);
                pages.saveAndFlush(row);
                roles.save(PageRoleEntity.founder(page,owner.userId(),NOW));
                roles.save(PageRoleEntity.of(page,actor.userId(),PageRole.ADMIN,owner.userId(),NOW));
            });
        }

        PageView update(NexoraPrincipal viewer,PageService.UpdateCommand command){
            return tx.execute(s->service.update(viewer,page,command));
        }
        PageView get(){return tx.execute(s->service.get(owner,page));}

        @Override public void close(){
            jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'pageId'=?",page.toString());
            jdbc.update("DELETE FROM pages_page WHERE id=?",page);
            emf.close();
        }
    }
}
