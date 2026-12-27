package com.nexora.pages.domain;

import com.nexora.identity.domain.CurrentRoleAuthorityService;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageView;
import com.nexora.pages.infrastructure.*;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.profiles.api.ProfileSummaries;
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

/** Actual page-local ADMIN plus current primary product-role eligibility for a manual owner handoff. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PageOwnerEligibilityDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void localAdminWithOnlyUserPermissionCannotBecomeOwner(){
        try(var f=new Fixture()){
            f.targetAccount("ACTIVE",Role.USER,null);
            assertThatThrownBy(f::transfer).isInstanceOfSatisfying(NexoraException.class,PageOwnerEligibilityDbTest::notEligible);
            assertThat(f.currentOwner()).isEqualTo(f.owner.userId());
            assertThat(f.role(f.heir.userId())).contains("ADMIN");
        }
    }

    @Test void expiredProfessionalGrantAndDiscoveryFallbackDoNotAuthorizeOwner(){
        try(var f=new Fixture()){
            f.targetAccount("ACTIVE",Role.CREATOR,NOW.minusSeconds(1));
            assertThatThrownBy(f::transfer).isInstanceOfSatisfying(NexoraException.class,PageOwnerEligibilityDbTest::notEligible);
            assertThat(f.currentOwner()).isEqualTo(f.owner.userId());
        }
    }

    @Test void currentRestrictedProfessionalAccountCannotBecomeOwner(){
        try(var f=new Fixture()){
            f.targetAccount("SUSPENDED",Role.CREATOR,null);
            assertThatThrownBy(f::transfer).isInstanceOfSatisfying(NexoraException.class,PageOwnerEligibilityDbTest::notEligible);
            assertThat(f.currentOwner()).isEqualTo(f.owner.userId());
        }
    }

    @Test void activeBusinessGrantIsEnoughAndOutgoingOwnerRemainsAdmin(){
        try(var f=new Fixture()){
            f.targetAccount("ACTIVE",Role.CREATOR,NOW.minusSeconds(1));
            f.grant(Role.BUSINESS,null);
            var receipt=f.transfer();
            assertThat(receipt.ownerUserId()).isEqualTo(f.heir.userId());
            assertThat(receipt.viewerRole()).isEqualTo(PageRole.ADMIN);
            assertThat(f.currentOwner()).isEqualTo(f.heir.userId());
            assertThat(f.role(f.owner.userId())).contains("ADMIN");
        }
    }

    @Test void targetGrantRevocationWinningBeforeTransferRefusesIneligibleOwner() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.targetAccount("ACTIVE",Role.CREATOR,null);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.executeWithoutResult(s->{
                assertThat(f.jdbc.update("DELETE FROM identity_user_role WHERE user_id=? AND role='CREATOR'",f.heir.userId())).isOne();
                held.countDown();await(release);
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(f::transfer);
                boolean waited=false;try{b.get(500,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){waited=true;}
                release.countDown();
                a.get(30,TimeUnit.SECONDS);
                try{b.get(30,TimeUnit.SECONDS);}catch(ExecutionException refused){/* inspect receipt */}
                assertThat(f.currentOwner()).isEqualTo(f.owner.userId());
                assertThat(waited).isTrue();
                assertThatThrownBy(()->b.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(NexoraException.class,PageOwnerEligibilityDbTest::notEligible));
            }finally{release.countDown();}
        }
    }

    @Test void targetStateTransitionWinningBeforeTransferRefusesOwner() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.targetAccount("ACTIVE",Role.BUSINESS,null);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.executeWithoutResult(s->{
                assertThat(f.jdbc.update("UPDATE identity_user SET state='SUSPENDED' WHERE id=?",f.heir.userId())).isOne();
                held.countDown();await(release);
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(f::transfer);
                boolean waited=false;try{b.get(500,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){waited=true;}
                release.countDown();
                a.get(30,TimeUnit.SECONDS);
                try{b.get(30,TimeUnit.SECONDS);}catch(ExecutionException refused){/* inspect receipt */}
                assertThat(f.currentOwner()).isEqualTo(f.owner.userId());
                assertThat(waited).isTrue();
                assertThatThrownBy(()->b.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(NexoraException.class,PageOwnerEligibilityDbTest::notEligible));
            }finally{release.countDown();}
        }
    }

    @Test void successfulTransferKeepsCurrentRoleProofUntilCommit() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.targetAccount("ACTIVE",Role.CREATOR,null);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.transferOwnership(f.owner,f.page,f.heir.userId());
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.tx.execute(s->f.jdbc.update("DELETE FROM identity_user_role WHERE user_id=? AND role='CREATOR'",f.heir.userId())));
                assertThatThrownBy(()->b.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(a.get(30,TimeUnit.SECONDS).ownerUserId()).isEqualTo(f.heir.userId());
                assertThat(b.get(30,TimeUnit.SECONDS)).isOne();
                assertThat(f.currentOwner()).isEqualTo(f.heir.userId());
            }finally{release.countDown();}
        }
    }

    private static void notEligible(NexoraException error){
        assertThat(error.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
        assertThat(error.details()).anySatisfy(d->{
            assertThat(d.field()).isEqualTo("newOwnerId");
            assertThat(d.code()).isEqualTo("OWNER_NOT_ELIGIBLE");
        });
    }
    private static void await(CountDownLatch gate) {
        try {
            if (!gate.await(30, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID page = UUID.randomUUID();
        final NexoraPrincipal owner = principal(), heir = principal(), admin = principal();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PageRoleRepository roles;
        final PageService service;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(PageEntity.class)
                    .addAnnotatedClass(PageRoleEntity.class).addAnnotatedClass(PageFollowerEntity.class)
                    .addAnnotatedClass(VerificationRequestEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var pages = factory.getRepository(PageRepository.class);
            roles = factory.getRepository(PageRoleRepository.class);
            var followers = factory.getRepository(PageFollowerRepository.class);
            var verifications = factory.getRepository(VerificationRequestRepository.class);
            var props = PropertiesFixture.defaults();
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            service = new PageService(pages, roles, followers, verifications, new PageAuthority(pages, roles),
                    new PageProjector(roles, followers, mock(ProfileSummaries.class)), mock(RateLimiter.class),
                    mock(DomainEventPublisher.class), new SignedCursor(props, clock), props, new ObjectMapper(), clock, new CurrentRoleAuthorityService(jdbc,clock));
            tx.executeWithoutResult(s -> {
                pages.saveAndFlush(PageEntity.create(page, "fixture-"+page, "Synthetic page", "Creator",
                        "Synthetic description", owner.userId(), NOW));
                roles.save(PageRoleEntity.founder(page, owner.userId(), NOW));
                roles.save(PageRoleEntity.of(page, heir.userId(), PageRole.ADMIN, owner.userId(), NOW));
                roles.save(PageRoleEntity.of(page, admin.userId(), PageRole.ADMIN, owner.userId(), NOW));
            });
        }

        void targetAccount(String state,Role role,Instant expiry){
            String handle="pf"+heir.userId().toString().replace("-","").substring(0,19);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region,account_type)
                    VALUES (?,?,?,?,?,'ADULT_18_PLUS','ROW','BUSINESS')
                    """,heir.userId(),handle,handle,"Synthetic heir",state);
            jdbc.update("""
                    INSERT INTO identity_user_role(id,user_id,role,granted_at,expires_at)
                    VALUES (?,?,?,?,?)
                    """,UUID.randomUUID(),heir.userId(),role.name(),java.sql.Timestamp.from(NOW.minusSeconds(3600)),
                    expiry==null?null:java.sql.Timestamp.from(expiry));
        }
        void grant(Role role,Instant expiry){
            jdbc.update("INSERT INTO identity_user_role(id,user_id,role,granted_at,expires_at) VALUES (?,?,?,?,?)",
                    UUID.randomUUID(),heir.userId(),role.name(),java.sql.Timestamp.from(NOW.minusSeconds(3600)),
                    expiry==null?null:java.sql.Timestamp.from(expiry));
        }
        PageView transfer(){return tx.execute(s->service.transferOwnership(owner,page,heir.userId()));}
        UUID currentOwner() {
            return jdbc.queryForObject("SELECT owner_user_id FROM pages_page WHERE id=?", UUID.class, page);
        }

        Optional<String> role(UUID user) {
            return jdbc.query("SELECT role FROM pages_role WHERE page_id=? AND user_id=?",
                    (rs, number) -> rs.getString(1), page, user).stream().findFirst();
        }

        int count() {
            return jdbc.queryForObject("SELECT count(*) FROM pages_role WHERE page_id=?", Integer.class, page);
        }

        @Override public void close() {
            jdbc.update("DELETE FROM pages_page WHERE id=?", page);
            jdbc.update("DELETE FROM identity_user_role WHERE user_id=?",heir.userId());
            jdbc.update("DELETE FROM identity_user WHERE id=?",heir.userId());
            emf.close();
        }
    }
}
