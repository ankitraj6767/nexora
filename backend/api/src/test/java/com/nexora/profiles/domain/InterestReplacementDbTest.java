package com.nexora.profiles.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.infrastructure.InterestStore;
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
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** Disposable actual owner lock and selection rows; curated reference vocabulary remains unchanged. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class InterestReplacementDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void concurrentDisjointFirstSelectionsCommitOneExactReplacementNotAUnion() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var other=f.replace(f.otherActor,List.of("music","travel"));
            var wrote=new CountDownLatch(1);
            var started=new CountDownLatch(1);
            var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.replace(f.actor,List.of("music","film-tv"));
                wrote.countDown();await(release);return receipt;
            }));
            try{
                assertThat(wrote.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->{started.countDown();return f.replace(f.actor,List.of("cricket","science"));});
                assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(()->second.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30,TimeUnit.SECONDS)).extracting(InterestChoice::key)
                        .containsExactly("music","film-tv");
                var receipt=second.get(30,TimeUnit.SECONDS);
                assertThat(receipt).extracting(InterestChoice::key).containsExactly("cricket","science");
                assertThat(f.mine(f.actor)).isEqualTo(receipt);
                assertThat(f.mine(f.otherActor)).isEqualTo(other);
                assertThat(f.explicitCount(f.owner)).isEqualTo(2);
                assertThat(f.explicitCount(f.other)).isEqualTo(2);
            }finally{release.countDown();}
        }
    }

    @Test void canonicalSameSelectionRetainsTimestampsAndValidationNeverOverwritesOtherOrDerivedRows() {
        try(var f=new Fixture()){
            var initial=f.replace(f.actor,List.of("  MUSIC ","music","Film-TV"));
            assertThat(initial).extracting(InterestChoice::key).containsExactly("music","film-tv");
            assertThat(initial).allSatisfy(choice->assertThat(choice.createdAt()).isEqualTo(NOW));
            f.clock.now=NOW.plusSeconds(30);
            var same=f.replace(f.actor,List.of("film-tv","MUSIC"));
            assertThat(same).isEqualTo(initial);
            var other=f.replace(f.otherActor,List.of("travel"));
            f.seedDerived("science");
            assertThat(f.mine(f.actor)).extracting(InterestChoice::source)
                    .containsExactly("EXPLICIT","EXPLICIT","DERIVED");
            var before=f.mine(f.actor);
            code(ErrorCode.VALIDATION_FAILED,()->f.replace(f.actor,List.of("music","synthetic-unknown-interest")));
            List<String> tooMany=f.store.activeTopics().stream().limit(31).map(InterestStore.Topic::key).toList();
            assertThat(tooMany).hasSize(31);
            code(ErrorCode.VALIDATION_FAILED,()->f.replace(f.actor,tooMany));
            assertThat(f.mine(f.actor)).isEqualTo(before);
            f.jdbc.update("UPDATE identity_user SET state='SUSPENDED' WHERE id=?",f.owner);
            code(ErrorCode.ACCOUNT_RESTRICTED,()->f.replace(f.actor,List.of()));
            assertThat(f.mine(f.actor)).isEqualTo(before);
            f.jdbc.update("UPDATE identity_user SET state='ACTIVE' WHERE id=?",f.owner);
            var cleared=f.replace(f.actor,List.of());
            assertThat(cleared).singleElement().satisfies(choice->{
                assertThat(choice.key()).isEqualTo("science");
                assertThat(choice.source()).isEqualTo("DERIVED");
            });
            assertThat(f.explicitCount(f.owner)).isZero();
            assertThat(f.mine(f.otherActor)).isEqualTo(other);
            var replacement=f.replace(f.actor,List.of("science"));
            assertThat(replacement).singleElement().satisfies(choice->assertThat(choice.source()).isEqualTo("EXPLICIT"));
            assertThat(f.explicitCount(f.owner)).isOne();
        }
    }

    private static void code(ErrorCode expected,Runnable op){
        assertThatThrownBy(op::run).isInstanceOfSatisfying(NexoraException.class,
                failure->assertThat(failure.code()).isEqualTo(expected));
    }
    private static void await(CountDownLatch latch){
        try{if(!latch.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }
    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
    private static final class AdjustableClock extends Clock{
        volatile Instant now=NOW;
        @Override public Instant instant(){return now;}
        @Override public ZoneId getZone(){return ZoneOffset.UTC;}
        @Override public Clock withZone(ZoneId zone){return Clock.fixed(now,zone);}
    }

    private static final class Fixture implements AutoCloseable{
        final UUID owner=UUID.randomUUID(),other=UUID.randomUUID();
        final NexoraPrincipal actor=principal(owner),otherActor=principal(other);
        final AdjustableClock clock=new AdjustableClock();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final InterestStore store;
        final InterestService service;

        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var users=factory.getRepository(UserRepository.class);
            var accounts=mock(AccountDirectory.class);
            when(accounts.lockStateForSecurityChange(any(UUID.class))).thenAnswer(call->
                    users.lockStateForSecurityChange(call.getArgument(0)).map(NexoraPrincipal.AccountState::valueOf));
            store=new InterestStore(jdbc);service=new InterestService(store,accounts,clock);
            for(UUID id:List.of(owner,other)){
                String handle="interest"+id.toString().replace("-","").substring(0,14);
                jdbc.update("""
                        INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                        VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW')
                        """,id,handle,handle,"Fixture");
            }
        }
        List<InterestChoice> replace(NexoraPrincipal viewer,List<String> keys){
            return tx.execute(s->service.replace(viewer,keys));
        }
        List<InterestChoice> mine(NexoraPrincipal viewer){return tx.execute(s->service.mine(viewer));}
        int explicitCount(UUID user){
            return jdbc.queryForObject("SELECT count(*) FROM profiles_interest WHERE user_id=? AND source='EXPLICIT'",
                    Integer.class,user);
        }
        void seedDerived(String key){
            jdbc.update("""
                    INSERT INTO profiles_interest(user_id,topic_id,weight,source,created_at)
                      SELECT ?,id,0.5,'DERIVED',? FROM profiles_interest_topic WHERE key=?
                    """,owner,java.sql.Timestamp.from(NOW),key);
        }
        @Override public void close(){
            for(UUID id:List.of(owner,other)){
                jdbc.update("DELETE FROM profiles_interest WHERE user_id=?",id);
                jdbc.update("DELETE FROM identity_user WHERE id=?",id);
            }
            emf.close();
        }
    }
}
