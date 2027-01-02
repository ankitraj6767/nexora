package com.nexora.stories.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.stories.api.StoryKind;
import com.nexora.stories.api.StoryPollResults;
import com.nexora.stories.api.StoryView;
import com.nexora.stories.infrastructure.*;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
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

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.mockito.AdditionalAnswers.delegatesTo;

/** Ordinary public story poll projection during a committed vote from another session. */
@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class StoryPollSnapshotDbTest {
    private static final Instant NOW=Instant.parse("2027-01-02T10:00:00Z");
    private record Poll(UUID story,UUID sticker){}

    @Test void concurrentVoteCannotProduceVoterWithZeroSelectedTallyOnDetail() throws Exception {
        concurrentRead(false);
    }

    @Test void concurrentVoteCannotProduceVoterWithZeroSelectedTallyOnAuthorSequence() throws Exception {
        concurrentRead(true);
    }

    private static void concurrentRead(boolean sequence) throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            Poll poll=f.seed();
            var tallied=new CountDownLatch(1);var committed=new CountDownLatch(1);
            var delegate=delegatesTo(f.votes);
            var gated=mock(StoryPollVoteRepository.class, invocation->{
                Object result=delegate.answer(invocation);
                // Pause after the real committed tally snapshot, before the projector consumes it.
                if(invocation.getMethod().getName().equals("tally")){
                    tallied.countDown();await(committed);
                }
                return result;
            });
            var reader=f.reader(gated);
            var read=pool.submit(()->f.tx.execute(s->{
                StoryView story=sequence
                        ? reader.byAuthor(actor(f.viewer),f.owner).getFirst()
                        : reader.get(actor(f.viewer),poll.story());
                return result(story);
            }));
            try{
                assertThat(tallied.await(20,TimeUnit.SECONDS)).isTrue();
                var receipt=f.vote(poll,f.viewer,1);
                assertThat(receipt.viewerVote()).isOne();
                assertThat(receipt.counts()).containsExactly(0L,1L);
            }finally{committed.countDown();}
            // One statement means the preceding read snapshot is entirely before this newly committed vote.
            var before=read.get(30,TimeUnit.SECONDS);
            assertThat(before).isEqualTo(new StoryPollResults(
                    List.of("Tea","Coffee"),null,null,null,true));
            var after=f.get(f.viewer,poll);
            assertThat(after.viewerVote()).isOne();
            assertThat(after.totalVotes()).isOne();
            assertThat(after.counts()).containsExactly(0L,1L);
            assertThat(after.canVote()).isFalse();
        }
    }

    @Test void ordinaryOwnerVoterAndUnvotedReadKeepExistingPollSemantics(){
        try(var f=new Fixture()){
            Poll poll=f.seed();
            var before=f.get(f.owner,poll);
            assertThat(before.counts()).containsExactly(0L,0L);
            assertThat(before.totalVotes()).isZero();
            assertThat(before.viewerVote()).isNull();assertThat(before.canVote()).isFalse();
            var first=f.vote(poll,f.viewer,0);
            assertThat(first.counts()).containsExactly(1L,0L);
            assertThat(first.totalVotes()).isOne();
            assertThat(first.viewerVote()).isZero();assertThat(first.canVote()).isFalse();
            var repeat=f.vote(poll,f.viewer,0);
            assertThat(repeat).isEqualTo(first);
            var unvoted=f.get(f.other,poll);
            assertThat(unvoted.counts()).isNull();assertThat(unvoted.totalVotes()).isNull();
            assertThat(unvoted.viewerVote()).isNull();assertThat(unvoted.canVote()).isTrue();
            var anonymous=f.tx.execute(s->result(f.reader(f.votes).get(null,poll.story())));
            assertThat(anonymous).isEqualTo(new StoryPollResults(List.of("Tea","Coffee"),null,null,null,false));
            var second=f.vote(poll,f.other,1);
            assertThat(second.counts()).containsExactly(1L,1L);
            assertThat(second.totalVotes()).isEqualTo(2L);assertThat(second.viewerVote()).isOne();
            var finalOwner=f.get(f.owner,poll);
            assertThat(finalOwner.totalVotes()).isEqualTo(2L);
            assertThat(finalOwner.counts()).containsExactly(1L,1L);
            assertThat(finalOwner.viewerVote()).isNull();assertThat(finalOwner.canVote()).isFalse();
        }
    }

    @Test void authorSequenceKeepsIndependentPollsAndOptionOrder(){
        try(var f=new Fixture()){
            Poll first=f.seed(),second=f.seed(),third=f.seed();
            f.vote(first,f.viewer,1);f.vote(second,f.other,0);
            var views=f.tx.execute(s->f.reader(f.votes).byAuthor(actor(f.viewer),f.owner));
            assertThat(views).hasSize(3);
            var byStory=new HashMap<UUID,StoryPollResults>();
            views.forEach(view->byStory.put(view.id(),result(view)));
            var selected=byStory.get(first.story());
            assertThat(selected.options()).containsExactly("Tea","Coffee");
            assertThat(selected.counts()).containsExactly(0L,1L);assertThat(selected.viewerVote()).isOne();
            for(Poll poll:List.of(second,third)){
                var unvoted=byStory.get(poll.story());
                assertThat(unvoted.options()).containsExactly("Tea","Coffee");
                assertThat(unvoted.viewerVote()).isNull();assertThat(unvoted.counts()).isNull();
                assertThat(unvoted.totalVotes()).isNull();assertThat(unvoted.canVote()).isTrue();
            }
        }
    }

    private static StoryPollResults result(StoryView story){return story.stickers().getFirst().poll();}
    private static void await(CountDownLatch latch){
        try{if(!latch.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }
    private static NexoraPrincipal actor(UUID id){
        return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID(),viewer=UUID.randomUUID(),other=UUID.randomUUID();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx;
        final StoryRepository stories;
        final StoryStickerRepository stickers;
        final StoryViewRepository views;
        final StoryPollVoteRepository votes;
        final StoryVisibility visibility=mock(StoryVisibility.class);
        final RateLimiter rate=mock(RateLimiter.class);
        final Clock clock=Clock.fixed(NOW,ZoneOffset.UTC);
        final ObjectMapper json=new ObjectMapper();
        final StoryPollService writer;

        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(StoryEntity.class)
                    .addAnnotatedClass(StoryStickerEntity.class).addAnnotatedClass(StoryViewEntity.class)
                    .addAnnotatedClass(StoryPollVoteEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);
            manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            stories=factory.getRepository(StoryRepository.class);stickers=factory.getRepository(StoryStickerRepository.class);
            views=factory.getRepository(StoryViewRepository.class);votes=factory.getRepository(StoryPollVoteRepository.class);
            // Ordinary visible public fixtures only; eligibility policy is unchanged and not under test.
            when(visibility.visible(any(),anyList())).thenAnswer(i->i.getArgument(1));
            writer=new StoryPollService(stories,stickers,votes,visibility,rate,json,clock);
        }

        Poll seed(){
            return tx.execute(s->{
                UUID story=UUID.randomUUID(),sticker=UUID.randomUUID();
                em.persist(StoryEntity.create(story,owner,StoryKind.TEXT,null,"Public poll fixture",null,
                        Audience.PUBLIC,Duration.ofHours(1),NOW.minusSeconds(1)));
                em.persist(StoryStickerEntity.of(sticker,story,StoryStickerEntity.StickerKind.POLL,
                        "{\"question\":\"Choose\",\"options\":[\"Tea\",\"Coffee\"]}",0.5,0.5));
                return new Poll(story,sticker);
            });
        }

        StoryService reader(StoryPollVoteRepository repository){
            var props=PropertiesFixture.defaults();var limits=mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var media=mock(MediaAccess.class);var accounts=mock(AccountDirectory.class);
            var projector=new StoryProjector(stickers,views,media,accounts,mock(ProfileSummaries.class),
                    mock(ViewerReactions.class),repository,json,clock);
            return new StoryService(stories,views,stickers,visibility,projector,media,mock(SocialGraph.class),
                    mock(PrivacyDecisionService.class),accounts,rate,mock(DomainEventPublisher.class),
                    new SignedCursor(props,clock),props,limits,json,clock);
        }
        StoryPollResults vote(Poll poll,UUID user,int option){
            return tx.execute(s->writer.vote(actor(user),poll.story(),poll.sticker(),option));
        }
        StoryPollResults get(UUID user,Poll poll){
            return tx.execute(s->result(reader(votes).get(actor(user),poll.story())));
        }
        @Override public void close(){
            emf.close();jdbc.update("DELETE FROM stories_story WHERE author_id=?",owner);
        }
    }
}
