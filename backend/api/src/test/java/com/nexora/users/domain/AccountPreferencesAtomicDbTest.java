package com.nexora.users.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.ContentLanguagePreferences;
import com.nexora.identity.api.HandlePolicy;
import com.nexora.identity.domain.AccountDirectoryService;
import com.nexora.identity.domain.AccountPreferenceService;
import com.nexora.identity.domain.SignupClusterDetector;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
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
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.*;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Ordinary multi-field native preference PATCH must be one committed account preference snapshot. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class AccountPreferencesAtomicDbTest {
    @Test void combinedPatchDoesNotExposeIntermediateLocaleBeforeReadingChoiceCommits() throws Exception {
        try(var f=new Fixture();var pool=Executors.newSingleThreadExecutor()){
            f.pause=true;
            var future=pool.submit(()->f.patch("hi-IN",null,List.of("hi","en"),true));
            try{
                assertThat(f.readingEntered.await(20,TimeUnit.SECONDS)).isTrue();
                var current=f.read();
                assertThat(current.locale()).isEqualTo("en-IN");
                assertThat(current.contentLanguages()).isEmpty();
                assertThat(current.translateAutomatically()).isFalse();
            }finally{f.releaseReading.countDown();}
            var receipt=future.get(30,TimeUnit.SECONDS);
            assertThat(receipt.locale()).isEqualTo("hi-IN");
            assertThat(receipt.contentLanguages()).containsExactly("hi","en");
            assertThat(receipt.translateAutomatically()).isTrue();
            assertThat(f.read()).isEqualTo(receipt);
        }
    }

    @Test void secondOrdinaryPreferenceWriteFailureRollsBackEntirePatch(){
        try(var f=new Fixture()){
            f.failReading=true;
            assertThatThrownBy(()->f.patch("hi-IN","Europe/Berlin",List.of("hi"),true))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
            var current=f.read();
            assertThat(current.locale()).isEqualTo("en-IN");
            assertThat(current.timezone()).isEqualTo("Asia/Kolkata");
            assertThat(current.contentLanguages()).isEmpty();
            assertThat(current.translateAutomatically()).isFalse();
        }
    }

    @Test void ordinaryCombinedReceiptAndSparseValidationStayExact(){
        try(var f=new Fixture()){
            var receipt=f.patch(" hi-in "," Europe/Berlin ",List.of("hi-IN","en","hi"),true);
            assertThat(receipt.locale()).isEqualTo("hi-IN");assertThat(receipt.timezone()).isEqualTo("Europe/Berlin");
            assertThat(receipt.contentLanguages()).containsExactly("hi","en");assertThat(receipt.translateAutomatically()).isTrue();
            assertThat(f.read()).isEqualTo(receipt);
            assertThatThrownBy(()->f.patch("en-IN",null,List.of("unsupported"),false))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThat(f.read()).isEqualTo(receipt);
            var cleared=f.patch(null,null,List.of(),null);
            assertThat(cleared.locale()).isEqualTo("hi-IN");assertThat(cleared.timezone()).isEqualTo("Europe/Berlin");
            assertThat(cleared.contentLanguages()).isEmpty();assertThat(cleared.translateAutomatically()).isTrue();
        }
    }

    @Test void singleWriterAndNoopKeepExistingCacheInvalidationAndReceipt(){
        try(var f=new Fixture()){
            var initial=f.read();
            assertThat(f.patch(null,null,null,null)).isEqualTo(initial);
            verifyNoInteractions(f.principalLoader);
            var reading=f.patch(null,null,List.of("hi"),true);
            assertThat(reading.locale()).isEqualTo(initial.locale());
            assertThat(reading.timezone()).isEqualTo(initial.timezone());
            assertThat(reading.contentLanguages()).containsExactly("hi");
            assertThat(reading.translateAutomatically()).isTrue();
            verifyNoInteractions(f.principalLoader);
            var locale=f.patch("hi-IN",null,null,null);
            assertThat(locale.locale()).isEqualTo("hi-IN");
            assertThat(locale.contentLanguages()).containsExactly("hi");
            assertThat(locale.translateAutomatically()).isTrue();
            assertThat(f.read()).isEqualTo(locale);
            verify(f.principalLoader).invalidate(f.owner);
            verifyNoMoreInteractions(f.principalLoader);
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID();
        final NexoraPrincipal viewer=new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),null,null,"en-IN","ROW");
        final JdbcTemplate jdbc;
        final org.hibernate.SessionFactory emf;
        final JpaTransactionManager manager;
        final TransactionTemplate tx;
        final AccountDirectory accounts;
        final PrincipalLoader principalLoader=mock(PrincipalLoader.class);
        final ContentLanguagePreferences reading;
        final AccountPreferencesController controller;
        final CountDownLatch readingEntered=new CountDownLatch(1),releaseReading=new CountDownLatch(1);
        volatile boolean pause,failReading;

        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);
            manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);var users=factory.getRepository(UserRepository.class);
            var clock=Clock.fixed(Instant.parse("2027-01-02T09:00:00Z"),ZoneOffset.UTC);
            var actualReading=new AccountPreferenceService(users,clock);
            ContentLanguagePreferences transactionalReading=proxy(actualReading,ContentLanguagePreferences.class);
            ObjectProvider<EffectiveLimits> limits=mock();
            var directory=new AccountDirectoryService(users,mock(EmailRepository.class),mock(UserRoleRepository.class),
                    mock(ReservedHandleRepository.class),mock(SignupAttemptRepository.class),mock(ContactChangeRepository.class),
                    mock(PhoneRepository.class),principalLoader,clock,PropertiesFixture.defaults(),mock(HandleHistoryStore.class),
                    new HandlePolicy(Duration.ofDays(14),Duration.ofDays(30)),mock(SignupClusterDetector.class),limits,
                    mock(DomainEventPublisher.class));
            ReflectionTestUtils.setField(directory,"entityManager",em);
            accounts=proxy(directory,AccountDirectory.class);
            reading=new ContentLanguagePreferences(){
                public Preferences of(UUID id){return transactionalReading.of(id);}
                public Preferences update(UUID id,List<String> languages,Boolean translate){
                    if(pause){
                        readingEntered.countDown();
                        try{if(!releaseReading.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
                        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
                    }
                    if(failReading){
                        return tx.execute(s->{
                            transactionalReading.update(id,languages,translate);
                            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
                        });
                    }
                    return transactionalReading.update(id,languages,translate);
                }
            };
            controller=new AccountPreferencesController(proxy(new AccountPreferencesService(accounts,reading),
                    AccountPreferencesService.class));
            String handle="atomic"+owner.toString().replace("-","").substring(0,15);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region,locale,timezone)
                    VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW','en-IN','Asia/Kolkata')
                    """,owner,handle,handle,"Synthetic atomic preference account");
        }
        private <T> T proxy(Object target,Class<T> type){
            var advice=new TransactionInterceptor();advice.setTransactionManager(manager);
            advice.setTransactionAttributeSource(new AnnotationTransactionAttributeSource());advice.afterPropertiesSet();
            var proxy=new ProxyFactory(target);proxy.addAdvice(advice);
            return type.cast(proxy.getProxy());
        }
        AccountPreferencesController.PreferencesView patch(String locale,String zone,List<String> languages,Boolean translate){
            CurrentPrincipal.set(viewer);
            try{return controller.update(new AccountPreferencesController.UpdateRequest(locale,zone,languages,translate));}
            finally{CurrentPrincipal.clear();}
        }
        AccountPreferencesController.PreferencesView read(){
            CurrentPrincipal.set(viewer);
            try{return controller.read();}
            finally{CurrentPrincipal.clear();}
        }
        @Override public void close(){releaseReading.countDown();jdbc.update("DELETE FROM identity_user WHERE id=?",owner);emf.close();}
    }
}
