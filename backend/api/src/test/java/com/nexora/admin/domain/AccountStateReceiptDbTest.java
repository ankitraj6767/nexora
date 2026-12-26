package com.nexora.admin.domain;

import com.nexora.admin.api.AdminSessionAccess;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.identity.api.HandlePolicy;
import com.nexora.identity.domain.AccountAdministrationService;
import com.nexora.identity.domain.AccountDirectoryService;
import com.nexora.identity.domain.SignupClusterDetector;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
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
import com.nexora.platform.security.Role;
import com.nexora.security.domain.AuditWriter;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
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
import java.util.*;
import java.util.concurrent.*;

import static com.nexora.platform.security.NexoraPrincipal.AccountState.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual disposable account state, outbox and append-only audit rows; no live identities or session provider. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class AccountStateReceiptDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void aPreviouslyManagedAccountIsRefreshedUnderTheCurrentTransitionLock() throws Exception {
        try(var f=new Fixture();var pool=Executors.newSingleThreadExecutor()){
            var loaded=new CountDownLatch(1);
            var continueAfterCommit=new CountDownLatch(1);
            var transition=pool.submit(()->f.tx.execute(s->{
                var previouslyLoaded=f.users.findById(f.owner).orElseThrow();
                assertThat(previouslyLoaded.getState()).isEqualTo(ACTIVE);
                loaded.countDown();await(continueAfterCommit);
                f.directory.transitionState(f.owner,DEACTIVATED,"Synthetic owner decision",NOW);
                return previouslyLoaded.getState();
            }));
            try {
                assertThat(loaded.await(20,TimeUnit.SECONDS)).isTrue();
                f.tx.executeWithoutResult(s->f.directory.transitionState(f.owner,SUSPENDED,"Synthetic other decision",NOW));
                continueAfterCommit.countDown();
                assertThat(transition.get(30,TimeUnit.SECONDS)).isEqualTo(DEACTIVATED);
                assertThat(f.state()).isEqualTo("DEACTIVATED");
                assertThat(f.stateEvents()).containsExactlyInAnyOrder("ACTIVE:SUSPENDED","SUSPENDED:DEACTIVATED");
            } finally {continueAfterCommit.countDown();}
        }
    }

    @Test void simultaneousSameAdministrativeDecisionIsOneRealTransitionAuditAndRevocationReceipt() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)) {
            when(f.sessions.revokeAllSessions(f.owner,"ACCOUNT_SUSPENDED")).thenReturn(1);
            var wrote=new CountDownLatch(1);
            var started=new CountDownLatch(1);
            var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                var receipt=f.admin.changeState(f.staff,f.owner,SUSPENDED,"Synthetic staff decision");
                wrote.countDown();await(release);return receipt;
            }));
            try {
                assertThat(wrote.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->{started.countDown();return f.tx.execute(s->
                        f.admin.changeState(f.otherStaff,f.owner,SUSPENDED,"Synthetic repeat"));});
                assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(()->second.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30,TimeUnit.SECONDS).state()).isEqualTo(SUSPENDED);
                assertThat(second.get(30,TimeUnit.SECONDS).state()).isEqualTo(SUSPENDED);
                assertThat(f.state()).isEqualTo("SUSPENDED");
                assertThat(f.stateEvents()).containsExactly("ACTIVE:SUSPENDED");
                assertThat(f.auditStates()).containsExactly("ACTIVE:SUSPENDED");
                assertThat(f.auditRevocations()).isOne();
                verify(f.sessions).revokeAllSessions(f.owner,"ACCOUNT_SUSPENDED");
                verifyNoMoreInteractions(f.sessions);
                // Existing two-person policy remains: only the already approved path sets a new ban.
                code(ErrorCode.APPROVAL_REQUIRED,()->f.tx.execute(s->
                        f.admin.changeState(f.staff,f.owner,BANNED,"Synthetic direct decision")));
                assertThat(f.auditStates()).containsExactly("ACTIVE:SUSPENDED");
                var approved=f.tx.execute(s->f.admin.applyApprovedBan(f.otherStaff,f.owner,"Synthetic approved decision"));
                assertThat(approved.state()).isEqualTo(BANNED);
                assertThat(f.tx.execute(s->f.admin.changeState(f.staff,f.owner,BANNED,"Synthetic no-op")).state())
                        .isEqualTo(BANNED);
                assertThat(f.stateEvents()).containsExactlyInAnyOrder("ACTIVE:SUSPENDED","SUSPENDED:BANNED");
                assertThat(f.auditStates()).containsExactlyInAnyOrder("ACTIVE:SUSPENDED","SUSPENDED:BANNED");
                verify(f.sessions).revokeAllSessions(f.owner,"ACCOUNT_BANNED");
                verifyNoMoreInteractions(f.sessions);
            } finally {release.countDown();}
        }
    }

    @Test void illegalTerminalRestoreAndUnknownStateReceiptNeverBecomeAudit() {
        try(var f=new Fixture()){
            // Synthetic terminal state only, not an account deletion or real user.
            f.tx.executeWithoutResult(s->f.directory.transitionState(f.owner,DELETED,"Synthetic terminal fixture",NOW));
            code(ErrorCode.CONFLICT,()->f.tx.execute(s->f.admin.changeState(
                    f.staff,f.owner,ACTIVE,"Synthetic restore refusal")));
            assertThat(f.state()).isEqualTo("DELETED");
            assertThat(f.stateEvents()).containsExactly("ACTIVE:DELETED");
            assertThat(f.auditStates()).isEmpty();
            verifyNoInteractions(f.sessions);
        }
    }

    private static void code(ErrorCode expected,Runnable action){
        assertThatThrownBy(action::run).isInstanceOfSatisfying(NexoraException.class,
                error->assertThat(error.code()).isEqualTo(expected));
    }
    private static void await(CountDownLatch latch){
        try{if(!latch.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }
    private static NexoraPrincipal staff(){
        return new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(Role.ADMIN),Set.of(),ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID();
        final NexoraPrincipal staff=staff(),otherStaff=staff();
        final AdminSessionAccess sessions=mock(AdminSessionAccess.class);
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final UserRepository users;
        final AccountDirectoryService directory;
        final AdminUserService admin;

        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class)
                    .addAnnotatedClass(OutboxEvent.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            users=factory.getRepository(UserRepository.class);
            var roles=factory.getRepository(UserRoleRepository.class);
            var mapper=new PlatformConfiguration().nexoraObjectMapper();
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),mapper,clock);
            var props=PropertiesFixture.defaults();
            ObjectProvider<EffectiveLimits> limits=mock();
            var loader=mock(PrincipalLoader.class);
            directory=new AccountDirectoryService(users,mock(EmailRepository.class),roles,mock(ReservedHandleRepository.class),
                    mock(SignupAttemptRepository.class),mock(ContactChangeRepository.class),mock(PhoneRepository.class),
                    loader,clock,props,mock(HandleHistoryStore.class),new HandlePolicy(Duration.ofDays(14),Duration.ofDays(30)),
                    mock(SignupClusterDetector.class),limits,events);
            ReflectionTestUtils.setField(directory,"entityManager",em);
            AccountAdministration administration=new AccountAdministrationService(users,roles,loader,props,events);
            var audit=new AuditWriter(jdbc,mapper,clock,mock(com.nexora.security.domain.AuditSealVerifier.class));
            admin=new AdminUserService(administration,directory,sessions,audit,clock);
            String handle="state"+owner.toString().replace("-","").substring(0,16);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                    VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW')
                    """,owner,handle,handle,"Fixture");
        }
        String state(){return jdbc.queryForObject("SELECT state FROM identity_user WHERE id=?",String.class,owner);}
        List<String> stateEvents(){
            return jdbc.queryForList("""
                    SELECT (payload->>'previousState')||':'||(payload->>'newState')
                      FROM platform_outbox_event WHERE aggregate_id=? AND event_type='identity.UserStateChanged'
                    """,String.class,owner);
        }
        List<String> auditStates(){
            return jdbc.queryForList("""
                    SELECT (before_state->>'state')||':'||(after_state->>'state')
                      FROM security_audit_event WHERE target_user_id=? AND action='admin.account.state-changed'
                    """,String.class,owner);
        }
        int auditRevocations(){
            return jdbc.queryForObject("""
                    SELECT count(*) FROM security_audit_event WHERE target_user_id=? AND action='admin.session.revoked'
                    """,Integer.class,owner);
        }
        @Override public void close(){
            jdbc.update("DELETE FROM platform_outbox_event WHERE aggregate_id=?",owner);
            jdbc.update("DELETE FROM identity_user WHERE id=?",owner);
            // Actual append-only synthetic audit rows are retained in the disposable database; never disable triggers.
            emf.close();
        }
    }
}
