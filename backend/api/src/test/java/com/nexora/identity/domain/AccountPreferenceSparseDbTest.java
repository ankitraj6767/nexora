package com.nexora.identity.domain;

import com.nexora.identity.api.ContentLanguagePreferences;
import com.nexora.identity.api.HandlePolicy;
import com.nexora.identity.infrastructure.*;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.PrincipalLoader;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import com.nexora.users.web.AccountPreferencesController;
import com.nexora.users.domain.AccountPreferencesService;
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

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Ordinary same-account independent language preference PATCH fields, real disposable identity row. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class AccountPreferenceSparseDbTest {
    private static final Instant NOW=Instant.parse("2027-01-02T09:00:00Z");

    @Test void readingLanguagesThenTranslationRetainBoth() throws Exception { race(Choice.LANGUAGES,Choice.TRANSLATE); }
    @Test void translationThenReadingLanguagesRetainBoth() throws Exception { race(Choice.TRANSLATE,Choice.LANGUAGES); }
    @Test void localeThenTimezoneRetainBoth() throws Exception { race(Choice.LOCALE,Choice.ZONE); }
    @Test void timezoneThenLocaleRetainBoth() throws Exception { race(Choice.ZONE,Choice.LOCALE); }
    @Test void localeAndReadingLanguagesRetainBoth() throws Exception { race(Choice.LOCALE,Choice.LANGUAGES); }
    @Test void readingLanguagesAndLocaleRetainBoth() throws Exception { race(Choice.LANGUAGES,Choice.LOCALE); }

    private enum Choice { LANGUAGES, TRANSLATE, LOCALE, ZONE }

    private static void race(Choice first,Choice second) throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                f.apply(first);held.countDown();await(release);return true;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.tx.execute(s->{f.apply(second);return true;}));
                try{b.get(3,TimeUnit.SECONDS);}catch(TimeoutException expected){/* waits when serialized */}
                release.countDown();assertThat(a.get(30,TimeUnit.SECONDS)).isTrue();assertThat(b.get(30,TimeUnit.SECONDS)).isTrue();
                var current=f.read();
                f.assertChoice(first,current);f.assertChoice(second,current);
            }finally{release.countDown();}
        }
    }

    @Test void sequentialSparseNormalisationAndClearingRemainExact(){
        try(var f=new Fixture()){
            f.tx.execute(s->f.directory.updateLocalePreferences(f.owner," hi-in "," Europe/Berlin "));
            f.tx.execute(s->f.reading.update(f.owner,List.of("hi-IN","en","hi"),true));
            var current=f.read();
            assertThat(current.locale()).isEqualTo("hi-IN");assertThat(current.timezone()).isEqualTo("Europe/Berlin");
            assertThat(current.contentLanguages()).containsExactly("hi","en");assertThat(current.translateAutomatically()).isTrue();
            f.tx.execute(s->f.reading.update(f.owner,List.of(),null));
            var cleared=f.read();
            assertThat(cleared.contentLanguages()).isEmpty();assertThat(cleared.translateAutomatically()).isTrue();
            assertThat(cleared.locale()).isEqualTo("hi-IN");assertThat(cleared.timezone()).isEqualTo("Europe/Berlin");
        }
    }

    @Test void invalidOrdinaryPreferenceChangeDoesNotOverwritePriorFields(){
        try(var f=new Fixture()){
            f.tx.execute(s->f.reading.update(f.owner,List.of("hi"),true));
            assertThatThrownBy(()->f.tx.execute(s->f.reading.update(f.owner,List.of("unsupported"),false)))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThatThrownBy(()->f.tx.execute(s->f.directory.updateLocalePreferences(f.owner,"hi-IN","+05:30")))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            var current=f.read();
            assertThat(current.contentLanguages()).containsExactly("hi");assertThat(current.translateAutomatically()).isTrue();
            assertThat(current.locale()).isEqualTo("en-IN");assertThat(current.timezone()).isEqualTo("Asia/Kolkata");
        }
    }

    @Test void rolledBackPreferenceDoesNotPersistOrBlockNextEdit(){
        try(var f=new Fixture()){
            f.tx.executeWithoutResult(s->{
                f.reading.update(f.owner,List.of("hi"),true);s.setRollbackOnly();
            });
            var before=f.read();
            assertThat(before.contentLanguages()).isEmpty();assertThat(before.translateAutomatically()).isFalse();
            f.tx.execute(s->f.directory.updateLocalePreferences(f.owner,"hi-IN",null));
            f.tx.execute(s->f.reading.update(f.owner,List.of("en","hi"),null));
            var after=f.read();
            assertThat(after.contentLanguages()).containsExactly("en","hi");
            assertThat(after.translateAutomatically()).isFalse();assertThat(after.locale()).isEqualTo("hi-IN");
        }
    }

    @Test void heldPreferenceForOneAccountDoesNotBlockIndependentAccount() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID second=UUID.randomUUID();f.seed(second);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.reading.update(f.owner,List.of("hi"),null);
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.tx.execute(s->f.directory.updateLocalePreferences(second,"hi-IN",null)));
                assertThat(b.get(15,TimeUnit.SECONDS).locale()).isEqualTo("hi-IN");
                release.countDown();assertThat(a.get(30,TimeUnit.SECONDS).contentLanguages()).containsExactly("hi");
                assertThat(f.read().locale()).isEqualTo("en-IN");
            }finally{release.countDown();}
        }
    }

    private static void await(CountDownLatch latch){
        try{if(!latch.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID();
        final List<UUID> fixtureUsers=new ArrayList<>();
        final NexoraPrincipal viewer=new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),null,null,"en-IN","ROW");
        final JdbcTemplate jdbc;
        final org.hibernate.SessionFactory emf;
        final TransactionTemplate tx;
        final AccountPreferenceService reading;
        final AccountDirectoryService directory;
        final PrincipalLoader principalLoader=mock(PrincipalLoader.class);

        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);
            manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);var users=factory.getRepository(UserRepository.class);
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            reading=new AccountPreferenceService(users,clock);
            ObjectProvider<EffectiveLimits> limits=mock();
            directory=new AccountDirectoryService(users,mock(EmailRepository.class),mock(UserRoleRepository.class),
                    mock(ReservedHandleRepository.class),mock(SignupAttemptRepository.class),mock(ContactChangeRepository.class),
                    mock(PhoneRepository.class),principalLoader,clock,PropertiesFixture.defaults(),mock(HandleHistoryStore.class),
                    new HandlePolicy(Duration.ofDays(14),Duration.ofDays(30)),mock(SignupClusterDetector.class),limits,
                    mock(DomainEventPublisher.class));
            ReflectionTestUtils.setField(directory,"entityManager",em);
            seed(owner);
        }
        void seed(UUID userId){
            fixtureUsers.add(userId);
            String handle="prefs"+userId.toString().replace("-","").substring(0,15);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region,locale,timezone)
                    VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW','en-IN','Asia/Kolkata')
                    """,userId,handle,handle,"Synthetic preference account");
        }
        void apply(Choice choice){
            switch(choice){
                case LANGUAGES -> {
                    ContentLanguagePreferences.Preferences result=reading.update(owner,List.of("hi","en"),null);
                    assertThat(result.contentLanguages()).containsExactly("hi","en");
                }
                case TRANSLATE -> assertThat(reading.update(owner,null,true).translateAutomatically()).isTrue();
                case LOCALE -> assertThat(directory.updateLocalePreferences(owner,"hi-IN",null).locale()).isEqualTo("hi-IN");
                case ZONE -> assertThat(directory.updateLocalePreferences(owner,null,"Europe/Berlin").timezone()).isEqualTo("Europe/Berlin");
            }
        }
        void assertChoice(Choice choice,AccountPreferencesController.PreferencesView current){
            switch(choice){
                case LANGUAGES -> assertThat(current.contentLanguages()).containsExactly("hi","en");
                case TRANSLATE -> assertThat(current.translateAutomatically()).isTrue();
                case LOCALE -> assertThat(current.locale()).isEqualTo("hi-IN");
                case ZONE -> assertThat(current.timezone()).isEqualTo("Europe/Berlin");
            }
        }
        AccountPreferencesController.PreferencesView read(){
            return tx.execute(s->{
                CurrentPrincipal.set(viewer);
                try{return new AccountPreferencesController(new AccountPreferencesService(directory,reading)).read();}
                finally{CurrentPrincipal.clear();}
            });
        }
        @Override public void close(){jdbc.batchUpdate("DELETE FROM identity_user WHERE id=?",fixtureUsers.stream().map(id->new Object[]{id}).toList());emf.close();}
    }
}
