package com.nexora.identity.domain;

import com.nexora.identity.api.HandlePolicy;
import com.nexora.identity.infrastructure.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.PrincipalLoader;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.*;
import java.util.UUID;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual synthetic account/email rows only; no OTP, session, mail or provider calls. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EmailVerificationStateDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void pendingEmailActivationAndCurrentStateDecisionCommitInOrder() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var verified=new CountDownLatch(1);
            var started=new CountDownLatch(1);
            var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.executeWithoutResult(s->{
                f.directory.completeEmailVerification(f.owner,f.address);
                verified.countDown();await(release);
            }));
            try{
                assertThat(verified.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->{
                    started.countDown();
                    f.tx.executeWithoutResult(s->f.directory.transitionState(f.owner,
                            NexoraPrincipal.AccountState.SUSPENDED,"Synthetic current-state decision",NOW));
                });
                assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
                boolean waited=false;
                try{second.get(500,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){waited=true;}
                release.countDown();
                first.get(30,TimeUnit.SECONDS);second.get(30,TimeUnit.SECONDS);
                assertThat(f.state()).isEqualTo("SUSPENDED");
                assertThat(f.verified()).isTrue();
                assertThat(f.stateEvents()).containsExactlyInAnyOrder("PENDING_VERIFICATION:ACTIVE","ACTIVE:SUSPENDED");
                assertThat(waited).isTrue();
            }finally{release.countDown();}
        }
    }


    @Test void existingPermittedRestrictedStatesRemainUnchanged() {
        for (var state : java.util.List.of(NexoraPrincipal.AccountState.SUSPENDED,
                NexoraPrincipal.AccountState.DELETION_PENDING)) {
            try (var f = new Fixture()) {
                f.jdbc.update("UPDATE identity_user SET state=? WHERE id=?", state.name(), f.owner);
                f.tx.executeWithoutResult(s -> f.directory.completeEmailVerification(f.owner, f.address));
                assertThat(f.state()).isEqualTo(state.name());
                assertThat(f.verified()).isTrue();
                assertThat(f.stateEvents()).isEmpty();
                assertThat(f.verifiedEvents()).isEqualTo(1);
            }
        }
    }

    @Test void terminalAuthenticationStatesDoNotMarkEmailVerified() {
        for (var state : java.util.List.of(NexoraPrincipal.AccountState.BANNED,
                NexoraPrincipal.AccountState.DELETED)) {
            try (var f = new Fixture()) {
                f.jdbc.update("UPDATE identity_user SET state=? WHERE id=?", state.name(), f.owner);
                assertThatThrownBy(() -> f.tx.executeWithoutResult(s ->
                        f.directory.completeEmailVerification(f.owner, f.address)))
                        .isInstanceOfSatisfying(NexoraException.class,
                                e -> assertThat(e.code()).isEqualTo(ErrorCode.ACCOUNT_RESTRICTED));
                assertThat(f.state()).isEqualTo(state.name());
                assertThat(f.verified()).isFalse();
                assertThat(f.stateEvents()).isEmpty();
                assertThat(f.verifiedEvents()).isZero();
            }
        }
    }

    @Test void newlyProvisionedManagedAccountCanBeVerifiedInSameTransaction() {
        try (var f = new Fixture(false)) {
            f.tx.executeWithoutResult(s -> {
                var user = UserEntity.register(f.owner, f.handle, "Fixture", LocalDate.of(1990, 1, 1),
                        "ROW", null, "en", "UTC", NOW);
                f.em.persist(user);
                f.em.persist(new EmailEntity(UUID.randomUUID(), f.owner, f.address, f.address,
                        com.nexora.platform.crypto.Hashing.sha256(f.address), true, NOW));
                f.em.flush();
                f.directory.completeEmailVerification(f.owner, f.address);
            });
            assertThat(f.state()).isEqualTo("ACTIVE");
            assertThat(f.verified()).isTrue();
            assertThat(f.stateEvents()).containsExactly("PENDING_VERIFICATION:ACTIVE");
            assertThat(f.verifiedEvents()).isEqualTo(1);
        }
    }

    private static void await(CountDownLatch latch){
        try{if(!latch.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }

    private static final class Fixture implements AutoCloseable{
        final UUID owner=UUID.randomUUID();
        final String address="fixture-"+owner+"@example.invalid";
        final String handle="verify"+owner.toString().replace("-","").substring(0,16);
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx;
        final AccountDirectoryService directory;

        Fixture(){ this(true); }

        Fixture(boolean seed){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class)
                    .addAnnotatedClass(EmailEntity.class).addAnnotatedClass(OutboxEvent.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            var users=factory.getRepository(UserRepository.class);
            var roles=factory.getRepository(UserRoleRepository.class);
            var emails=factory.getRepository(EmailRepository.class);
            var mapper=new PlatformConfiguration().nexoraObjectMapper();
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),mapper,clock);
            var props=PropertiesFixture.defaults();
            ObjectProvider<EffectiveLimits> limits=mock();
            directory=new AccountDirectoryService(users,emails,roles,mock(ReservedHandleRepository.class),
                    mock(SignupAttemptRepository.class),mock(ContactChangeRepository.class),mock(PhoneRepository.class),
                    mock(PrincipalLoader.class),clock,props,mock(HandleHistoryStore.class),
                    new HandlePolicy(Duration.ofDays(14),Duration.ofDays(30)),mock(SignupClusterDetector.class),limits,events);
            ReflectionTestUtils.setField(directory,"entityManager",em);
            if (!seed) return;
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                    VALUES (?,?,?,?, 'PENDING_VERIFICATION','ADULT_18_PLUS','ROW')
                    """,owner,handle,handle,"Fixture");
            jdbc.update("""
                    INSERT INTO identity_email(id,user_id,address,normalized,lookup_hash,is_primary)
                    VALUES (?,?,?,?,?,true)
                    """,UUID.randomUUID(),owner,address,address,
                    com.nexora.platform.crypto.Hashing.sha256(address));
        }
        String state(){return jdbc.queryForObject("SELECT state FROM identity_user WHERE id=?",String.class,owner);}
        boolean verified(){return Boolean.TRUE.equals(jdbc.queryForObject(
                "SELECT verified_at IS NOT NULL FROM identity_email WHERE user_id=?",Boolean.class,owner));}
        java.util.List<String> stateEvents(){return jdbc.queryForList("""
                SELECT (payload->>'previousState')||':'||(payload->>'newState') FROM platform_outbox_event
                 WHERE aggregate_id=? AND event_type='identity.UserStateChanged'
                """,String.class,owner);}
        int verifiedEvents(){return jdbc.queryForObject(
                "SELECT COUNT(*) FROM platform_outbox_event WHERE aggregate_id=? AND event_type='identity.UserVerified'",
                Integer.class,owner);}
        @Override public void close(){
            jdbc.update("DELETE FROM platform_outbox_event WHERE aggregate_id=?",owner);
            jdbc.update("DELETE FROM identity_user WHERE id=?",owner);
            emf.close();
        }
    }
}
