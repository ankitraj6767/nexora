package com.nexora.reactions.domain;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.*;
import com.nexora.reactions.infrastructure.*;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.*;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
/** Ordinary desired-state reaction PUT receipts and committed per-type counters. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ReactionPutConsistencyDbTest {
    @Test void ordinarySequentialSamePutThenSwitchCountsOne() {
        try(var f=new Fixture()) {
            f.put("LIKE");
            assertThat(f.put("LIKE").total()).isOne();
            assertThat(f.put("LOVE").breakdown()).isEqualTo(Map.of("LOVE",1L));
            assertThat(f.current().total()).isOne();
            verify(f.target,times(1)).adjustCounter(f.item,1);
        }
    }
    @Test void ordinarySimultaneousSameInitialPutBothSucceedAndCountOne() throws Exception {
        concurrentPuts(false,"LIKE","LIKE");
    }
    @Test void ordinarySimultaneousDifferentInitialPutsLeaveOneCurrentType() throws Exception {
        concurrentPuts(false,"LIKE","LOVE");
    }
    @Test void ordinarySimultaneousSameSwitchBothSucceedAndCountOne() throws Exception {
        concurrentPuts(true,"LOVE","LOVE");
    }
    @Test void ordinarySimultaneousDifferentSwitchesLeaveOneCurrentType() throws Exception {
        concurrentPuts(true,"LOVE","WOW");
    }
    @Test void ordinarySimultaneousDifferentSwitchesReverseOrderLeaveOneCurrentType() throws Exception {
        concurrentPuts(true,"WOW","LOVE");
    }
    private static void concurrentPuts(boolean existing,String firstType,String secondType) throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            if(existing)f.put("LIKE");
            var firstWritten=new CountDownLatch(1);
            var release=new CountDownLatch(1);
            var secondStarted=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.put(firstType);
                firstWritten.countDown();
                await(release);
                return receipt;
            }));
            try {
                assertThat(firstWritten.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->{
                    secondStarted.countDown();
                    return f.put(secondType);
                });
                assertThat(secondStarted.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(()->b.get(400,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                var first=a.get(30,TimeUnit.SECONDS);
                var second=b.get(30,TimeUnit.SECONDS);
                assertThat(first.ownReaction()).isEqualTo(firstType);
                assertThat(first.breakdown()).isEqualTo(Map.of(firstType,1L));
                assertThat(second.ownReaction()).isEqualTo(secondType);
                assertThat(second.breakdown()).isEqualTo(Map.of(secondType,1L));
                var current=f.current();
                assertThat(current.ownReaction()).isEqualTo(secondType);
                assertThat(current.total()).isOne();
                assertThat(current.breakdown()).isEqualTo(Map.of(secondType,1L));
                assertThat(f.tx.<Long>execute(s->f.actual.countForTarget("POST",f.item))).isOne();
                verify(f.target,times(1)).adjustCounter(f.item,1);
                verify(f.events,times(1)).publish(any(com.nexora.reactions.api.ReactionCreated.class));
            }finally{release.countDown();}
        }
    }
    private static void await(CountDownLatch latch){
        try{if(!latch.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }
    static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID(),item=UUID.randomUUID(),author=UUID.randomUUID();
        final NexoraPrincipal actor=new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of(),null,null,"en",null);
        final org.hibernate.SessionFactory emf;final TransactionTemplate tx;final JdbcTemplate jdbc;
        final ReactionRepository actual;final ReactionCounterStore counters;final ReactionTypeRepository types;
        final ReactableTarget target=mock(ReactableTarget.class);final DomainEventPublisher events=mock(DomainEventPublisher.class);
        final ReactionService ordinary;
        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(ReactionEntity.class).addAnnotatedClass(ReactionTypeEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            actual=factory.getRepository(ReactionRepository.class);types=factory.getRepository(ReactionTypeRepository.class);
            counters=new ReactionCounterStore(jdbc);
            when(target.targetType()).thenReturn(ReactionTarget.POST);
            when(target.resolveForActor(actor,item)).thenReturn(Optional.of(new ReactableTarget.Resolved(item,author)));
            ordinary=service(actual);
        }
        ReactionService service(ReactionRepository repository){
            var props=PropertiesFixture.defaults();var clock=Clock.fixed(Instant.parse("2026-12-30T00:00:00Z"),ZoneOffset.UTC);
            return new ReactionService(repository,counters,types,mock(RateLimiter.class),events,clock,List.of(target),
                    new SignedCursor(props,clock),props,mock(PrivacyDecisionService.class));
        }
        ReactionService.ReactionState put(String type){return put(ordinary,type);}
        ReactionService.ReactionState put(ReactionService service,String type){return tx.execute(s->service.react(actor,ReactionTarget.POST,item,type));}
        ReactionService.ReactionState current(){return tx.execute(s->ordinary.state(actor,ReactionTarget.POST,item));}
        @Override public void close(){emf.close();}
    }
}
