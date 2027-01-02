package com.nexora.reactions.domain;

import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ReactableTarget;
import com.nexora.reactions.api.ReactionTarget;
import com.nexora.reactions.infrastructure.ReactionCounterStore;
import com.nexora.reactions.infrastructure.ReactionRepository;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.AdditionalAnswers.delegatesTo;
import static org.mockito.Mockito.*;

/** Ordinary own-reaction GET and one committed same-target desired-state PUT from another session. */
@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class ReactionStateSnapshotDbTest {
    @Test void currentLikeThenConcurrentLoveCannotMixOldOwnTypeAndNewTotals() throws Exception {
        concurrentRead("LIKE","LOVE");
    }

    @Test void currentLoveThenConcurrentLikeCannotMixOldOwnTypeAndNewTotals() throws Exception {
        concurrentRead("LOVE","LIKE");
    }

    private static void concurrentRead(String first,String second) throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.put(first);
            var captured=new CountDownLatch(1);var committed=new CountDownLatch(1);
            var edgeDelegate=delegatesTo(f.actual);
            var edges=mock(ReactionRepository.class,invocation->{
                Object result=edgeDelegate.answer(invocation);
                if(invocation.getMethod().getName().equals("findOwn")){
                    captured.countDown();await(committed);
                }
                return result;
            });
            var countDelegate=delegatesTo(f.counters);
            var counts=mock(ReactionCounterStore.class,invocation->{
                Object result=countDelegate.answer(invocation);
                if(invocation.getMethod().getName().equals("stateSnapshot")){
                    captured.countDown();await(committed);
                }
                return result;
            });
            var reader=service(f.ordinaryFixture,edges,counts);
            var reading=pool.submit(()->f.tx.execute(s->reader.state(f.actor,ReactionTarget.POST,f.item)));
            try{
                assertThat(captured.await(20,TimeUnit.SECONDS)).isTrue();
                var changed=f.put(second);
                assertThat(changed).isEqualTo(new ReactionService.ReactionState(1,Map.of(second,1L),second));
            }finally{committed.countDown();}
            // Since the snapshot statement completed before the switch, every part must be the old state.
            assertThat(reading.get(30,TimeUnit.SECONDS))
                    .isEqualTo(new ReactionService.ReactionState(1,Map.of(first,1L),first));
            assertThat(f.current())
                    .isEqualTo(new ReactionService.ReactionState(1,Map.of(second,1L),second));
        }
    }

    @Test void ordinaryEmptyStateAndDistinctViewerWithoutReactionRemainExact(){
        try(var f=new Fixture()){
            var other=new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),
                    NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");
            when(f.target.resolveForActor(other,f.item)).thenReturn(Optional.of(new ReactableTarget.Resolved(f.item,f.author)));
            assertThat(f.current()).isEqualTo(new ReactionService.ReactionState(0,Map.of(),null));
            f.put("LIKE");
            var otherState=f.tx.execute(s->f.ordinary.state(other,ReactionTarget.POST,f.item));
            assertThat(otherState).isEqualTo(new ReactionService.ReactionState(1,Map.of("LIKE",1L),null));
            var changed=f.tx.execute(s->f.ordinary.react(other,ReactionTarget.POST,f.item,"LOVE"));
            assertThat(changed).isEqualTo(new ReactionService.ReactionState(2,Map.of("LIKE",1L,"LOVE",1L),"LOVE"));
            var tied=f.current();
            assertThat(tied).isEqualTo(new ReactionService.ReactionState(2,Map.of("LIKE",1L,"LOVE",1L),"LIKE"));
            assertThat(tied.breakdown().keySet()).containsExactly("LIKE","LOVE");
            var third=new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),
                    NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                    Set.of(),null,null,"en","IN");
            when(f.target.resolveForActor(third,f.item)).thenReturn(Optional.of(new ReactableTarget.Resolved(f.item,f.author)));
            f.tx.execute(s->f.ordinary.react(third,ReactionTarget.POST,f.item,"LOVE"));
            var ranked=f.current();
            assertThat(ranked).isEqualTo(new ReactionService.ReactionState(3,Map.of("LIKE",1L,"LOVE",2L),"LIKE"));
            assertThat(ranked.breakdown().keySet()).containsExactly("LOVE","LIKE");
            when(f.target.resolveForActor(null,f.item)).thenReturn(Optional.of(new ReactableTarget.Resolved(f.item,f.author)));
            var publicState=f.tx.execute(s->f.ordinary.state(null,ReactionTarget.POST,f.item));
            assertThat(publicState).isEqualTo(new ReactionService.ReactionState(3,Map.of("LIKE",1L,"LOVE",2L),null));
        }
    }

    private static ReactionService service(ReactionPutConsistencyDbTest.Fixture f,ReactionRepository repo,
                                           ReactionCounterStore counters){
        var props=PropertiesFixture.defaults();
        var clock=Clock.fixed(Instant.parse("2026-12-30T00:00:00Z"),ZoneOffset.UTC);
        return new ReactionService(repo,counters,f.types,mock(RateLimiter.class),f.events,clock,List.of(f.target),
                new SignedCursor(props,clock),props,mock(PrivacyDecisionService.class));
    }

    private static void await(CountDownLatch latch){
        try{if(!latch.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }

    /** Reuse the existing real JPA/JDBC ordinary PUT fixture; remove only this test's generated rows. */
    private static final class Fixture implements AutoCloseable {
        final ReactionPutConsistencyDbTest.Fixture ordinaryFixture=new ReactionPutConsistencyDbTest.Fixture();
        final ReactionRepository actual=ordinaryFixture.actual;
        final ReactionCounterStore counters=ordinaryFixture.counters;
        final ReactableTarget target=ordinaryFixture.target;
        final NexoraPrincipal actor=ordinaryFixture.actor;
        final UUID item=ordinaryFixture.item,author=ordinaryFixture.author;
        final ReactionService ordinary=ordinaryFixture.ordinary;
        final org.springframework.transaction.support.TransactionTemplate tx=ordinaryFixture.tx;
        ReactionService.ReactionState put(String type){return ordinaryFixture.put(type);}
        ReactionService.ReactionState current(){return ordinaryFixture.current();}
        @Override public void close(){
            try{
                ordinaryFixture.jdbc.update("DELETE FROM reactions_reaction WHERE target_type='POST' AND target_id=?",item);
                ordinaryFixture.jdbc.update("DELETE FROM reactions_counter_shard WHERE target_type='POST' AND target_id=?",item);
            }finally{ordinaryFixture.close();}
        }
    }
}
