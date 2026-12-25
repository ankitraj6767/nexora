package com.nexora.auth.domain;

import com.nexora.auth.api.SecurityEvents;
import com.nexora.auth.infrastructure.OAuthAuthorizationStore;
import com.nexora.auth.infrastructure.OAuthIdentityRepository;
import com.nexora.auth.infrastructure.OAuthSignupRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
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
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Own-account connected-method receipts; real disposable rows/locks/outbox, mocked provider and confirmation. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class OAuthConnectedReceiptDbTest {
    private static final Instant ORIGINAL = Instant.parse("2026-12-01T10:00:00.123456Z");

    @Test void overlappingDisconnectsKeepOneSignInMethodAndOneSecurityReceipt() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            f.seed(OAuthProvider.GOOGLE, ORIGINAL);
            f.seed(OAuthProvider.APPLE, ORIGINAL);
            when(f.owner.hasPassword(f.user)).thenReturn(false);
            var start = new CountDownLatch(1);
            var a = pool.submit(() -> { start.await(); return f.unlinkOutcome(OAuthProvider.GOOGLE, ORIGINAL); });
            var b = pool.submit(() -> { start.await(); return f.unlinkOutcome(OAuthProvider.APPLE, ORIGINAL); });
            start.countDown();
            assertThat(List.of(a.get(20, TimeUnit.SECONDS), b.get(20, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder("OK", ErrorCode.CONFLICT.name());
            assertThat(f.status().connected()).hasSize(1);
            assertThat(f.eventCount()).isEqualTo(1);
            verify(f.owner, times(1)).confirm(any(), isNull(), any());
            verifyNoInteractions(f.mailer);
        }
    }

    @Test void exactOwnerVersionRejectsStaleReplacementAndLegacyRequestsStillWork() {
        try (var f = new Fixture()) {
            when(f.owner.hasPassword(f.user)).thenReturn(true);
            f.seed(OAuthProvider.GOOGLE, ORIGINAL);
            f.tx.executeWithoutResult(s -> f.oauth.unlink(f.actor(), OAuthProvider.GOOGLE, null, ORIGINAL));
            f.clock.time=ORIGINAL.plusSeconds(10).plusNanos(333);
            f.mockLink(OAuthProvider.GOOGLE);
            var linked=f.tx.execute(s -> f.oauth.link(f.actor(), OAuthProvider.GOOGLE, null, null, null,
                    "synthetic-token", "synthetic-nonce"));
            assertThat(linked.linkedAt()).isEqualTo(f.status().connected().getFirst().linkedAt());
            assertThat(linked.linkedAt()).isEqualTo(ORIGINAL.plusSeconds(10));
            assertThat(f.unlinkOutcome(OAuthProvider.GOOGLE, ORIGINAL)).isEqualTo(ErrorCode.CONFLICT.name());
            assertThat(f.status().connected()).containsExactly(linked);
            assertThat(f.eventCount()).isEqualTo(2);
            assertThat(f.unlinkOutcome(OAuthProvider.GOOGLE, linked.linkedAt())).isEqualTo("OK");
            assertThat(f.unlinkOutcome(OAuthProvider.GOOGLE, linked.linkedAt())).isEqualTo(ErrorCode.CONFLICT.name());
            assertThat(f.eventCount()).isEqualTo(3);
            f.seed(OAuthProvider.APPLE, ORIGINAL);
            f.tx.executeWithoutResult(s -> f.oauth.unlink(f.actor(), OAuthProvider.APPLE, null));
            assertThat(f.status().connected()).isEmpty();
            assertThat(f.eventCount()).isEqualTo(4);
            assertThat(f.unlinkOutcome(OAuthProvider.APPLE, null)).isEqualTo(ErrorCode.NOT_FOUND.name());
        }
    }

    @Test void linkAndUnlinkShareOwnerLockAndRestrictedAccountDoesNotChange() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            when(f.owner.hasPassword(f.user)).thenReturn(true);
            f.seed(OAuthProvider.GOOGLE, ORIGINAL);
            f.clock.time=ORIGINAL.plusSeconds(20);
            f.mockLink(OAuthProvider.GOOGLE);
            CountDownLatch confirmationEntered=new CountDownLatch(1), release=new CountDownLatch(1);
            doAnswer(call -> {
                confirmationEntered.countDown();
                if (!release.await(20,TimeUnit.SECONDS)) throw new IllegalStateException("fixture timeout");
                return null;
            }).when(f.owner).confirm(any(),isNull(),any());
            var removal=pool.submit(() -> f.unlinkOutcome(OAuthProvider.GOOGLE, ORIGINAL));
            assertThat(confirmationEntered.await(10,TimeUnit.SECONDS)).isTrue();
            var replacement=pool.submit(() -> f.tx.execute(s -> f.oauth.link(f.actor(),OAuthProvider.GOOGLE,null,null,null,
                    "synthetic-token","synthetic-nonce")));
            try {
                // The provider was mocked, so only the shared local account transaction can delay this write.
                assertThatThrownBy(() -> replacement.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            } finally { release.countDown(); }
            assertThat(removal.get(20,TimeUnit.SECONDS)).isEqualTo("OK");
            var linked=replacement.get(20,TimeUnit.SECONDS);
            assertThat(f.status().connected()).containsExactly(linked);
            assertThat(f.eventCount()).isEqualTo(2);
            f.jdbc.update("UPDATE identity_user SET state='SUSPENDED' WHERE id=?",f.user);
            assertThat(f.unlinkOutcome(OAuthProvider.GOOGLE,linked.linkedAt())).isEqualTo(ErrorCode.ACCOUNT_RESTRICTED.name());
            assertThat(f.status().connected()).containsExactly(linked);
            assertThat(f.eventCount()).isEqualTo(2);
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID user=UUID.randomUUID();
        final AdjustableClock clock=new AdjustableClock(ORIGINAL);
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final OAuthIdentityRepository identities;
        final OwnerConfirmation owner=mock(OwnerConfirmation.class);
        final OAuthProviders providers=mock(OAuthProviders.class);
        final OAuthAuthorizationStore authorizations=mock(OAuthAuthorizationStore.class);
        final AuthMailer mailer=mock(AuthMailer.class);
        final OAuthService oauth;

        Fixture() {
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(OAuthIdentityEntity.class).addAnnotatedClass(UserEntity.class)
                    .addAnnotatedClass(UserRoleEntity.class).addAnnotatedClass(OutboxEvent.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            identities=factory.getRepository(OAuthIdentityRepository.class);
            var users=factory.getRepository(UserRepository.class);
            var accounts=mock(AccountDirectory.class);
            when(accounts.lockStateForSecurityChange(any(UUID.class))).thenAnswer(call ->
                    users.lockStateForSecurityChange(call.getArgument(0)).map(NexoraPrincipal.AccountState::valueOf));
            when(accounts.primaryEmailAddress(any())).thenReturn(Optional.empty());
            when(owner.method(user)).thenReturn("step-up");
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            oauth=new OAuthService(providers,new OAuthProperties(List.of(),null,null),authorizations,identities,
                    mock(OAuthSignupRepository.class),accounts,mock(LoginService.class),owner,mailer,
                    mock(RateLimiter.class),events,clock,mock(SignupRules.class));
            String handle="fixture"+user.toString().replace("-","").substring(0,14);
            jdbc.update("INSERT INTO identity_user(id,handle,handle_normalized,display_name,state) VALUES (?,?,?,?, 'ACTIVE')",
                    user,handle,handle,"Fixture");
        }
        void seed(OAuthProvider provider,Instant at) {
            tx.executeWithoutResult(s -> identities.save(new OAuthIdentityEntity(UUID.randomUUID(),user,provider,
                    "fixture-old-"+UUID.randomUUID(),"fixture@example.invalid",at)));
        }
        void mockLink(OAuthProvider provider) {
            when(providers.verify(provider,"synthetic-token")).thenReturn(new OAuthProviders.VerifiedIdentity(provider,
                    "fixture-new-"+UUID.randomUUID(),"new@example.invalid",true,"Fixture","synthetic-nonce"));
            when(authorizations.consume(any(byte[].class),eq(provider),eq(OAuthAuthorizationStore.Purpose.LINK),any()))
                    .thenReturn(Optional.of(Optional.of(user)));
        }
        String unlinkOutcome(OAuthProvider provider,Instant expected) {
            try { tx.executeWithoutResult(s -> oauth.unlink(actor(),provider,null,expected));return "OK"; }
            catch(NexoraException e) {return e.code().name();}
        }
        OAuthService.Status status() {return tx.execute(s -> oauth.status(actor()));}
        int eventCount() {return jdbc.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE aggregate_id=? AND event_type=?",
                Integer.class,user,SecurityEvents.AccountSecurityChanged.TYPE);}
        NexoraPrincipal actor() {return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("oauth","totp"),null,null,"en","IN");}
        @Override public void close() {
            jdbc.update("DELETE FROM platform_outbox_event WHERE aggregate_id=? AND event_type=?",user,SecurityEvents.AccountSecurityChanged.TYPE);
            jdbc.update("DELETE FROM auth_oauth_identity WHERE user_id=?",user);
            jdbc.update("DELETE FROM identity_user WHERE id=?",user);
            emf.close();
        }
    }
    private static final class AdjustableClock extends Clock {
        volatile Instant time;
        AdjustableClock(Instant time) {this.time=time;}
        @Override public Instant instant() {return time;}
        @Override public ZoneId getZone() {return ZoneOffset.UTC;}
        @Override public Clock withZone(ZoneId zone) {return this;}
    }
}
