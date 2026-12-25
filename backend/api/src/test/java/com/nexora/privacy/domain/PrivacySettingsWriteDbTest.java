package com.nexora.privacy.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.*;
import com.nexora.privacy.infrastructure.ConsentLedgerStore;
import com.nexora.privacy.infrastructure.PrivacySettingsRepository;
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

/** Real disposable account owner locks, settings document, explicit keys, history and consent ledger. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PrivacySettingsWriteDbTest {
    private static final Instant NOW=Instant.parse("2026-12-01T10:00:00.123456Z");
    private static final String BIRTHDAY=PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY.key();

    @Test void simultaneousFirstAndExistingPartialWritesPreserveExactSettingsHistoryAndConsent() throws Exception {
        try(var f=new Fixture(NexoraPrincipal.AgeBand.ADULT_18_PLUS);var pool=Executors.newFixedThreadPool(2)) {
            assertThat(f.read().explicitKeys()).isEmpty();
            var first=ordered(pool,f,Map.of(PrivacySetting.PROFILE_VISIBILITY.key(),"FRIENDS",PrivacySetting.ANALYTICS_TELEMETRY.key(),false),
                    Map.of(PrivacySetting.PROFILE_SEARCHABILITY.key(),"NO_ONE",PrivacySetting.PERSONALISED_RECOMMENDATIONS.key(),false));
            assertThat(first.getFirst().level(PrivacySetting.PROFILE_VISIBILITY)).isEqualTo(PrivacyLevel.FRIENDS);
            var merged=first.get(1);
            assertThat(merged.level(PrivacySetting.PROFILE_VISIBILITY)).isEqualTo(PrivacyLevel.FRIENDS);
            assertThat(merged.level(PrivacySetting.PROFILE_SEARCHABILITY)).isEqualTo(PrivacyLevel.NO_ONE);
            assertThat(merged.flag(PrivacySetting.ANALYTICS_TELEMETRY)).isFalse();
            assertThat(merged.flag(PrivacySetting.PERSONALISED_RECOMMENDATIONS)).isFalse();
            assertThat(merged.explicitKeys()).containsExactlyInAnyOrder(PrivacySetting.PROFILE_VISIBILITY.key(),
                    PrivacySetting.PROFILE_SEARCHABILITY.key(),PrivacySetting.ANALYTICS_TELEMETRY.key(),PrivacySetting.PERSONALISED_RECOMMENDATIONS.key());
            assertThat(f.read()).isEqualTo(merged);assertThat(f.rows()).isOne();assertThat(f.historyCount()).isEqualTo(4);
            assertThat(f.ledgerCount()).isEqualTo(2);
            assertThat(f.ledger.latestFor(f.user,ConsentPurpose.ANALYTICS).orElseThrow().outcome()).isEqualTo(ConsentDecision.Outcome.WITHDRAWN);
            assertThat(f.ledger.latestFor(f.user,ConsentPurpose.PERSONALISATION).orElseThrow().outcome()).isEqualTo(ConsentDecision.Outcome.WITHDRAWN);
            f.clock.time=NOW.plusSeconds(1);
            var existing=ordered(pool,f,Map.of(PrivacySetting.FOLLOW_APPROVAL_REQUIRED.key(),true),Map.of(BIRTHDAY,"FRIENDS"));
            var current=existing.get(1);
            assertThat(current.flag(PrivacySetting.FOLLOW_APPROVAL_REQUIRED)).isTrue();
            assertThat(current.level(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY)).isEqualTo(PrivacyLevel.FRIENDS);
            assertThat(current.level(PrivacySetting.PROFILE_VISIBILITY)).isEqualTo(PrivacyLevel.FRIENDS);
            assertThat(current.flag(PrivacySetting.ANALYTICS_TELEMETRY)).isFalse();
            assertThat(current.explicitKeys()).containsAll(merged.explicitKeys()).hasSize(6);
            assertThat(f.read()).isEqualTo(current);assertThat(f.historyCount()).isEqualTo(6);assertThat(f.ledgerCount()).isEqualTo(2);
            f.clock.time=NOW.plusSeconds(2);
            var granted=f.update(Map.of(PrivacySetting.ANALYTICS_TELEMETRY.key(),true));
            assertThat(granted.flag(PrivacySetting.ANALYTICS_TELEMETRY)).isTrue();
            assertThat(f.ledger.latestFor(f.user,ConsentPurpose.ANALYTICS).orElseThrow().outcome()).isEqualTo(ConsentDecision.Outcome.GRANTED);
            assertThat(f.ledger.latestFor(f.user,ConsentPurpose.PERSONALISATION).orElseThrow().outcome()).isEqualTo(ConsentDecision.Outcome.WITHDRAWN);
            assertThat(f.historyCount()).isEqualTo(7);assertThat(f.ledgerCount()).isEqualTo(3);
            assertThat(f.update(Map.of(PrivacySetting.ANALYTICS_TELEMETRY.key(),true))).isEqualTo(granted);
            assertThat(f.historyCount()).isEqualTo(7);assertThat(f.ledgerCount()).isEqualTo(3);
        }
    }

    @Test void currentMinorFloorAndUnknownStoredDocumentNeverBecomeAWriteOrConsent() {
        try(var f=new Fixture(NexoraPrincipal.AgeBand.MINOR_13_17)) {
            // The authenticated actor deliberately has a stale adult age band; the actual locked account is a minor.
            assertCode(ErrorCode.VALIDATION_FAILED,()->f.update(Map.of(BIRTHDAY,"FRIENDS")),"MINOR_LOCKED");
            assertThat(f.rows()).isZero();assertThat(f.historyCount()).isZero();assertThat(f.ledgerCount()).isZero();
            var minor=f.update(Map.of(PrivacySetting.FOLLOW_APPROVAL_REQUIRED.key(),true));
            assertThat(minor.minor()).isTrue();
            assertThat(minor.level(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY)).isEqualTo(PrivacyLevel.NO_ONE);
            assertThat(minor.flag(PrivacySetting.FOLLOW_APPROVAL_REQUIRED)).isTrue();
            assertThat(f.historyCount()).isEqualTo(1);assertThat(f.ledgerCount()).isZero();
            for(String invalid:List.of("{\"privacy\":{\"profile\":{\"visibility\":\"BAD\"}}}",
                    "{\"privacy\":{\"future\":{\"unrecognised\":true}}}","[]","{\"privacy.profile.visibility\":\"EVERYONE\"}")) {
                f.seed(invalid,new String[0]);String before=f.signature();
                assertCode(ErrorCode.DEPENDENCY_UNAVAILABLE,()->f.update(Map.of(PrivacySetting.ANALYTICS_TELEMETRY.key(),true)),null);
                assertThat(f.signature()).isEqualTo(before);assertThat(f.historyCount()).isEqualTo(1);assertThat(f.ledgerCount()).isZero();
            }
            f.seed("{}",new String[]{PrivacySetting.PROFILE_VISIBILITY.key()});String unresolved=f.signature();
            assertCode(ErrorCode.DEPENDENCY_UNAVAILABLE,()->f.update(Map.of(PrivacySetting.ANALYTICS_TELEMETRY.key(),true)),null);
            assertThat(f.signature()).isEqualTo(unresolved);assertThat(f.ledgerCount()).isZero();
            f.jdbc.update("UPDATE identity_user SET state='SUSPENDED' WHERE id=?",f.user);
            assertCode(ErrorCode.ACCOUNT_RESTRICTED,()->f.update(Map.of(PrivacySetting.FOLLOW_APPROVAL_REQUIRED.key(),false)),null);
            assertThat(f.signature()).isEqualTo(unresolved);
        }
    }

    private static List<PrivacySettings> ordered(ExecutorService pool,Fixture f,Map<String,Object> first,Map<String,Object> second)throws Exception {
        var written=new CountDownLatch(1);var started=new CountDownLatch(1);var release=new CountDownLatch(1);
        var a=pool.submit(()->f.tx.execute(s->{var receipt=f.service.update(f.actor,first);written.countDown();
            try{if(!release.await(20,TimeUnit.SECONDS))throw new IllegalStateException("fixture timeout");}
            catch(InterruptedException ex){Thread.currentThread().interrupt();throw new IllegalStateException(ex);}return receipt;}));
        try {
            assertThat(written.await(20,TimeUnit.SECONDS)).isTrue();
            var b=pool.submit(()->{started.countDown();return f.update(second);});
            assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
            assertThatThrownBy(()->b.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            release.countDown();return List.of(a.get(30,TimeUnit.SECONDS),b.get(30,TimeUnit.SECONDS));
        }finally{release.countDown();}
    }
    private static void assertCode(ErrorCode code,Runnable op,String fieldCode) {
        assertThatThrownBy(op::run).isInstanceOfSatisfying(NexoraException.class,e->{assertThat(e.code()).isEqualTo(code);
            if(fieldCode!=null)assertThat(e.details()).singleElement().satisfies(d->assertThat(d.code()).isEqualTo(fieldCode));});
    }
    private static final class Fixture implements AutoCloseable {
        final UUID user=UUID.randomUUID();final JdbcTemplate jdbc;final EntityManagerFactory emf;final TransactionTemplate tx;
        final ConsentLedgerStore ledger;final PrivacySettingsService service;
        final AdjustableClock clock=new AdjustableClock(NOW);
        final NexoraPrincipal actor=new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
        Fixture(NexoraPrincipal.AgeBand band){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(PrivacySettingsEntity.class).addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var repo=factory.getRepository(PrivacySettingsRepository.class);var users=factory.getRepository(UserRepository.class);
            var accounts=mock(AccountDirectory.class);
            when(accounts.lockStateForSecurityChange(any(UUID.class))).thenAnswer(call->users.lockStateForSecurityChange(call.getArgument(0)).map(NexoraPrincipal.AccountState::valueOf));
            when(accounts.findById(any(UUID.class))).thenAnswer(call->users.findById(call.getArgument(0)).map(u->new AccountDirectory.Account(u.getId(),"fixture","Fixture",u.getState(),u.getAgeBand(),"en","UTC",u.getRegion(),null,false,false)));
            ledger=new ConsentLedgerStore(jdbc);service=new PrivacySettingsService(repo,new PrivacySettingsCodec(new PlatformConfiguration().nexoraObjectMapper()),accounts,ledger,clock);
            String handle="priv"+user.toString().replace("-","").substring(0,16);
            jdbc.update("INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region) VALUES (?,?,?,?, 'ACTIVE',?, 'ROW')",user,handle,handle,"Fixture",band.name());
        }
        PrivacySettings update(Map<String,Object> changes){return tx.execute(s->service.update(actor,changes));}
        PrivacySettings read(){return tx.execute(s->service.own(actor));}
        int rows(){return jdbc.queryForObject("SELECT count(*) FROM privacy_settings WHERE user_id=?",Integer.class,user);}
        int historyCount(){return jdbc.queryForObject("SELECT count(*) FROM privacy_settings_change WHERE user_id=?",Integer.class,user);}
        int ledgerCount(){return jdbc.queryForObject("SELECT count(*) FROM privacy_consent_record WHERE user_id=?",Integer.class,user);}
        void seed(String json,String[] explicit){
            jdbc.execute((org.springframework.jdbc.core.ConnectionCallback<Void>) c->{try(var q=c.prepareStatement("INSERT INTO privacy_settings(user_id,settings,explicit_keys) VALUES (?,?::jsonb,?) ON CONFLICT(user_id) DO UPDATE SET settings=EXCLUDED.settings,explicit_keys=EXCLUDED.explicit_keys")){
                q.setObject(1,user);q.setString(2,json);var array=c.createArrayOf("text",explicit);try{q.setArray(3,array);q.executeUpdate();}finally{array.free();}return null;}});
        }
        String signature(){return jdbc.queryForObject("SELECT settings::text || ':' || explicit_keys::text || ':' || version::text || ':' || updated_at::text FROM privacy_settings WHERE user_id=?",String.class,user);}
        @Override public void close(){jdbc.update("DELETE FROM privacy_settings_change WHERE user_id=?",user);jdbc.update("DELETE FROM privacy_consent_record WHERE user_id=?",user);jdbc.update("DELETE FROM privacy_settings WHERE user_id=?",user);jdbc.update("DELETE FROM identity_user WHERE id=?",user);emf.close();}
    }
    private static final class AdjustableClock extends Clock {
        volatile Instant time;AdjustableClock(Instant time){this.time=time;}
        @Override public Instant instant(){return time;}@Override public ZoneId getZone(){return ZoneOffset.UTC;}@Override public Clock withZone(ZoneId zone){return this;}
    }
}
