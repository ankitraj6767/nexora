package com.nexora.posts.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PollView;
import com.nexora.posts.infrastructure.*;
import com.nexora.testing.PropertiesFixture;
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
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class PollLifecycleDbTest {
    private static final Instant NOW=Instant.parse("2026-12-29T00:00:00Z");
    @Test void ordinarySingleChoiceSwitchAndWithdrawKeepDistinctCount() {
        try(var f=new Fixture(false,NOW.plusSeconds(30))) {
            assertThat(f.cast(f.a,List.of(f.red)).totalVotes()).isOne();
            var change=f.cast(f.a,List.of(f.blue));
            assertThat(change.totalVotes()).isOne();
            assertThat(change.viewerOptionIds()).containsExactly(f.blue);
            assertThat(change.options()).extracting(PollView.Option::voteCount).containsExactly(0,1);
            assertThat(f.cast(f.a,List.of(f.blue)).totalVotes()).isOne();
            var withdrawn=f.withdraw(f.a);
            assertThat(withdrawn.totalVotes()).isZero();
            assertThat(withdrawn.resultsVisible()).isFalse();
            assertThat(f.withdraw(f.a).totalVotes()).isZero();
        }
    }
    @Test void ordinaryConcurrentMultiChoiceReplacementsStayWhole() throws Exception {
        try(var f=new Fixture(true,NOW.plusSeconds(30));var pool=Executors.newFixedThreadPool(2)) {
            var first=pool.submit(()->f.cast(f.a,List.of(f.red,f.blue)));
            var second=pool.submit(()->f.cast(f.a,List.of(f.blue)));
            assertThat(first.get(30,TimeUnit.SECONDS).totalVotes()).isOne();
            assertThat(second.get(30,TimeUnit.SECONDS).totalVotes()).isOne();
            var current=f.read(f.a);
            assertThat(current.totalVotes()).isOne();
            assertThat(current.viewerOptionIds()).contains(f.blue);
            assertThat(current.options().get(1).voteCount()).isOne();
            assertThat(current.options().get(0).voteCount()).isEqualTo(current.viewerOptionIds().contains(f.red)?1:0);
        }
    }
    @Test void ordinaryConcurrentDistinctVotersCountEachOnce() throws Exception {
        try(var f=new Fixture(true,NOW.plusSeconds(30));var pool=Executors.newFixedThreadPool(2)) {
            var first=pool.submit(()->f.cast(f.a,List.of(f.red,f.blue)));
            var second=pool.submit(()->f.cast(f.b,List.of(f.blue)));
            assertThat(List.of(first.get(30,TimeUnit.SECONDS).totalVotes(),second.get(30,TimeUnit.SECONDS).totalVotes()))
                    .containsExactlyInAnyOrder(1,2);
            var current=f.read(f.a);
            assertThat(current.totalVotes()).isEqualTo(2);
            assertThat(current.options()).extracting(PollView.Option::voteCount).containsExactly(1,2);
        }
    }
    @Test void closedPollResultsAreStableAndMutationRefused() {
        try(var f=new Fixture(false,NOW)) {
            assertThatThrownBy(()->f.cast(f.a,List.of(f.red))).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.POLL_CLOSED));
            assertThatThrownBy(()->f.withdraw(f.a)).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.POLL_CLOSED));
            var closed=f.read(f.a);
            assertThat(closed.closed()).isTrue();
            assertThat(closed.resultsVisible()).isTrue();
            assertThat(closed.canVote()).isFalse();
            assertThat(closed.totalVotes()).isZero();
            assertThat(closed.options()).extracting(PollView.Option::voteCount).containsExactly(0,0);
        }
    }
    @Test void openPollWithholdsOptionCountsForUnvotedAndAnonymousReaders() {
        try(var f=new Fixture(false,NOW.plusSeconds(30))) {
            f.cast(f.a,List.of(f.red));
            var unvoted=f.read(f.b);
            var anonymous=f.tx.execute(s->f.service.forPost(f.post,null).orElseThrow());
            for(var view:List.of(unvoted,anonymous)) {
                assertThat(view.totalVotes()).isOne();
                assertThat(view.resultsVisible()).isFalse();
                assertThat(view.viewerOptionIds()).isEmpty();
                assertThat(view.options()).extracting(PollView.Option::voteCount).containsOnlyNulls();
                assertThat(view.options()).extracting(PollView.Option::id).containsExactly(f.red,f.blue);
            }
        }
    }

    @Test void batchKeepsEachPollAndCurrentSelectionIndependent() {
        try(var first=new Fixture(false,NOW.plusSeconds(30));var second=new Fixture(true,NOW.plusSeconds(30))) {
            first.cast(first.a,List.of(first.red));
            second.cast(second.b,List.of(second.red,second.blue));
            var all=first.tx.execute(s->first.service.forPosts(List.of(first.post,second.post,UUID.randomUUID()),first.a.userId()));
            assertThat(all.keySet()).containsExactlyInAnyOrder(first.post,second.post);
            assertThat(all.get(first.post).viewerOptionIds()).containsExactly(first.red);
            assertThat(all.get(first.post).options()).extracting(PollView.Option::voteCount).containsExactly(1,0);
            assertThat(all.get(second.post).viewerOptionIds()).isEmpty();
            assertThat(all.get(second.post).totalVotes()).isOne();
            assertThat(all.get(second.post).resultsVisible()).isFalse();
            assertThat(all.get(second.post).options()).extracting(PollView.Option::voteCount).containsOnlyNulls();
            assertThat(all.get(second.post).options()).extracting(PollView.Option::id).containsExactly(second.red,second.blue);
        }
    }

    @Test void ordinaryConcurrentReadHasConsistentSinglePollSnapshot() throws Exception { readDuringVote(false); }
    @Test void ordinaryConcurrentReadHasConsistentBatchPollSnapshot() throws Exception { readDuringVote(true); }
    private static void readDuringVote(boolean batch) throws Exception {
        try(var f=new Fixture(false,NOW.plusSeconds(30));var pool=Executors.newFixedThreadPool(2)) {
            f.cast(f.a,List.of(f.red));
            var readStarted=new CountDownLatch(1);
            var voteCommitted=new CountDownLatch(1);
            var gated=mock(PollRepository.class,withSettings().defaultAnswer(org.mockito.AdditionalAnswers.delegatesTo(f.polls)));
            doAnswer(i->{
                var found=f.polls.readSnapshots(i.getArgument(0),i.getArgument(1));
                readStarted.countDown();await(voteCommitted);return found;
            }).when(gated).readSnapshots(anyCollection(),eq(f.a.userId()));
            var reader=f.service(gated);
            var reading=pool.submit(()->f.tx.execute(s->batch?reader.forPosts(List.of(f.post),f.a.userId()).get(f.post):reader.forPost(f.post,f.a.userId()).orElseThrow()));
            try{
                assertThat(readStarted.await(20,TimeUnit.SECONDS)).isTrue();
                assertThat(f.cast(f.b,List.of(f.blue)).totalVotes()).isEqualTo(2);
            }finally{voteCommitted.countDown();}
            var view=reading.get(30,TimeUnit.SECONDS);
            assertThat(view.resultsVisible()).isTrue();
            assertThat(view.viewerOptionIds()).containsExactly(f.red);
            int sum=view.options().stream().mapToInt(PollView.Option::voteCount).sum();
            assertThat(sum).isEqualTo(view.totalVotes());
        }
    }
    private static void await(CountDownLatch gate) {
        try{if(!gate.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }
    private static NexoraPrincipal actor() {
        return new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en",null);
    }
    private static final class Fixture implements AutoCloseable {
        final UUID post=UUID.randomUUID(),poll=UUID.randomUUID(),red=UUID.randomUUID(),blue=UUID.randomUUID();
        final NexoraPrincipal a=actor(),b=actor();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PollRepository polls;
        final PollOptionRepository options;
        final PollVoteRepository votes;
        final PostRepository posts;
        final PollService service;
        Fixture(boolean multi,Instant closes) {
            var ds=ThrowawayPostgres.dataSource();
            jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class)
                    .addAnnotatedClass(PollEntity.class).addAnnotatedClass(PollOptionEntity.class).addAnnotatedClass(PollVoteEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            polls=factory.getRepository(PollRepository.class);
            options=factory.getRepository(PollOptionRepository.class);
            votes=factory.getRepository(PollVoteRepository.class);
            posts=factory.getRepository(PostRepository.class);
            service=service(polls);
            jdbc.update("INSERT INTO posts_post(id,author_id,kind,body,audience,state,created_at,updated_at) VALUES(?,?,'POLL','Synthetic published poll','PUBLIC','PUBLISHED',?,?)",post,UUID.randomUUID(),java.sql.Timestamp.from(NOW.minusSeconds(60)),java.sql.Timestamp.from(NOW.minusSeconds(60)));
            jdbc.update("INSERT INTO posts_poll(id,post_id,multiple_choice,closes_at,created_at) VALUES(?,?,?,?,?)",poll,post,multi,java.sql.Timestamp.from(closes),java.sql.Timestamp.from(NOW.minusSeconds(60)));
            jdbc.update("INSERT INTO posts_poll_option(id,poll_id,label,sort_order) VALUES(?,?,'Red',0),(?,?,'Blue',1)",red,poll,blue,poll);
        }
        PollService service(PollRepository repository){return new PollService(repository,options,votes,posts,mock(PostVisibility.class),PropertiesFixture.defaults(),Clock.fixed(NOW,ZoneOffset.UTC));}
        PollView cast(NexoraPrincipal who,List<UUID> selections){return tx.execute(s->service.vote(who,post,poll,selections));}
        PollView withdraw(NexoraPrincipal who){return tx.execute(s->service.withdraw(who,post,poll));}
        PollView read(NexoraPrincipal who){return tx.execute(s->service.forPost(post,who.userId()).orElseThrow());}
        @Override public void close(){jdbc.update("DELETE FROM posts_post WHERE id=?",post);emf.close();}
    }
}
