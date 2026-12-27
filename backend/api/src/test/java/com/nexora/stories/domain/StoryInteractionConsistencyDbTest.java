package com.nexora.stories.domain;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.*;
import com.nexora.media.domain.*;
import com.nexora.media.infrastructure.*;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.storage.ObjectStoragePort;
import com.nexora.privacy.api.*;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.stories.api.*;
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
import java.util.concurrent.atomic.AtomicBoolean;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.AdditionalAnswers.delegatesTo;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class StoryInteractionConsistencyDbTest {
 static final Instant NOW=Instant.parse("2026-12-27T15:00:00Z");
 record Pair(UUID story,UUID sticker){}
 @Test void sameOrdinaryPollChoiceFromTwoSessionsReturnsSameVote() throws Exception {
  try(var f=new Fixture()){
   var p=f.text();var held=f.holdPollLookup(p,f.viewer);
   var results=f.parallelLocked(held,()->f.vote(p,f.viewer,0),()->f.vote(p,f.viewer,0));
   assertThat(f.votesCount(p)).isOne();
   assertThat(results).allSatisfy(r->{assertThat(r.failure()).isNull();assertThat(r.vote().viewerVote()).isZero();assertThat(r.vote().totalVotes()).isOne();});
  }
 }
 @Test void distinctOrdinaryPollChoicesKeepExactlyOneImmutableVote() throws Exception {
  try(var f=new Fixture()){
   var p=f.text();var held=f.holdPollLookup(p,f.viewer);
   var results=f.parallelLocked(held,()->f.vote(p,f.viewer,0),()->f.vote(p,f.viewer,1));
   assertThat(f.votesCount(p)).isOne();
   assertThat(results.stream().filter(r->r.failure()==null)).hasSize(1);
   assertThat(results.stream().map(Result::failure).filter(Objects::nonNull)).singleElement()
     .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.POLL_ALREADY_VOTED));
  }
 }
 @Test void sequentialPollRepeatAndDistinctVotersAreOrdinaryControls(){
  try(var f=new Fixture()){
   var p=f.text();assertThat(f.vote(p,f.viewer,0).totalVotes()).isOne();assertThat(f.vote(p,f.viewer,0).viewerVote()).isZero();
   assertThatThrownBy(()->f.vote(p,f.viewer,1)).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.POLL_ALREADY_VOTED));
   assertThat(f.vote(p,f.other,1).counts()).containsExactly(1L,1L);assertThat(f.votesCount(p)).isEqualTo(2);
  }
 }
 @Test void twoOrdinaryViewerSessionsReportOneCompletedView() throws Exception {
  try(var f=new Fixture()){
   var p=f.text();f.simultaneousViewWrites(p,f.viewer);
   var results=f.parallel(()->{f.watch(p,f.viewer,false);return null;},()->{f.watch(p,f.viewer,true);return null;});
   assertThat(results).allSatisfy(r->assertThat(r.failure()).isNull());
   assertThat(f.viewRows(p)).isOne();assertThat(f.count(p)).isOne();assertThat(f.completed(p,f.viewer)).isTrue();
  }
 }
 @Test void twoDistinctOrdinaryViewersRemainCounted() throws Exception {
  try(var f=new Fixture()){
   var p=f.text();var entered=new CountDownLatch(1);var release=new CountDownLatch(1);var once=new AtomicBoolean(true);
   doAnswer(c->{f.rawStories.recountViews(p.story());if(once.compareAndSet(true,false)){entered.countDown();await(release);}return null;}).when(f.stories).recountViews(p.story());
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(()->f.watch(p,f.viewer,false));assertThat(entered.await(10,TimeUnit.SECONDS)).isTrue();
    var pid=new java.util.concurrent.atomic.AtomicInteger();var starting=new CountDownLatch(1);
    var b=pool.submit(()->f.tx.executeWithoutResult(t->{pid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));starting.countDown();f.watch(p,f.other,true);}));
    try{assertThat(starting.await(10,TimeUnit.SECONDS)).isTrue();f.waitLock(pid.get());}finally{release.countDown();}
    a.get(20,TimeUnit.SECONDS);b.get(20,TimeUnit.SECONDS);
   }
   assertThat(f.viewRows(p)).isEqualTo(2);assertThat(f.count(p)).isEqualTo(2);
  }
 }
 @Test void sequentialMarksPreserveCompletionAndOwnerIsNotCounted(){
  try(var f=new Fixture()){
   var p=f.text();f.watch(p,f.owner,true);f.watch(p,f.viewer,false);f.watch(p,f.viewer,true);f.watch(p,f.viewer,false);f.watch(p,f.other,false);
   assertThat(f.viewRows(p)).isEqualTo(2);assertThat(f.count(p)).isEqualTo(2);assertThat(f.completed(p,f.viewer)).isTrue();assertThat(f.completed(p,f.other)).isFalse();
  }
 }
 @Test void unrelatedVotersOnSamePollNeedNotWaitForOneAnother() throws Exception {
  try(var f=new Fixture()){
   var p=f.text();var held=f.holdPollLookup(p,f.viewer);
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(()->f.vote(p,f.viewer,0));assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
    try{var b=pool.submit(()->f.vote(p,f.other,1));assertThat(b.get(10,TimeUnit.SECONDS).viewerVote()).isOne();}finally{held.release.countDown();}
    assertThat(a.get(20,TimeUnit.SECONDS).counts()).containsExactly(1L,1L);
   }
   assertThat(f.votesCount(p)).isEqualTo(2);
  }
 }
 @Test void completedUpgradeRetainsOriginalViewingInstant(){
  try(var f=new Fixture()){
   var p=f.text();Instant viewedAt=NOW.minusSeconds(1);
   f.tx.executeWithoutResult(t->{f.em.persist(StoryViewEntity.of(p.story(),f.viewer,false,viewedAt));f.rawStories.recountViews(p.story());});
   f.watch(p,f.viewer,true);f.watch(p,f.viewer,false);
   assertThat(f.completed(p,f.viewer)).isTrue();assertThat(f.count(p)).isOne();
   assertThat(f.jdbc.queryForObject("SELECT viewed_at FROM stories_view WHERE story_id=? AND viewer_id=?",java.time.OffsetDateTime.class,p.story(),f.viewer).toInstant()).isEqualTo(viewedAt);
  }
 }
 @Test void heldRecountAndOrdinaryEvictionConverge() throws Exception {
  try(var f=new Fixture()){
   var p=f.text();f.watch(p,f.viewer,false);f.watch(p,f.other,true);
   var third=UUID.randomUUID();var held=new Held();
   doAnswer(c->{f.rawStories.recountViews(p.story());held.hold();return null;}).when(f.stories).recountViews(p.story());
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(()->f.watch(p,third,true));assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
    var pid=new java.util.concurrent.atomic.AtomicInteger();var started=new CountDownLatch(1);
    var b=pool.submit(()->f.tx.executeWithoutResult(t->{
     pid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));started.countDown();
     var payload=new ObjectMapper().createObjectNode().put("blockerId",f.owner.toString()).put("blockedId",f.viewer.toString());
     new StoryBlockPurgeHandler(f.views,f.stories).handle(mock(com.nexora.platform.event.OutboxEvent.class),payload);
    }));
    try{assertThat(started.await(10,TimeUnit.SECONDS)).isTrue();f.waitLock(pid.get());}finally{held.release.countDown();}
    a.get(20,TimeUnit.SECONDS);b.get(20,TimeUnit.SECONDS);
   }
   assertThat(f.viewRows(p)).isEqualTo(2);assertThat(f.count(p)).isEqualTo(2);
  }
 }
 static final class Held {
  final AtomicBoolean first=new AtomicBoolean(true);final CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);
  void hold(){if(first.compareAndSet(true,false)){entered.countDown();await(release);}}
 }
 static NexoraPrincipal principal(UUID id){return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");}
 static void await(CountDownLatch l){try{if(!l.await(15,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}}
 static void rendezvous(CyclicBarrier b){try{b.await(10,TimeUnit.SECONDS);}catch(Exception e){throw new AssertionError("fixture barrier",e);}}
 record Result(StoryPollResults vote,Throwable failure){}
 static final class Fixture implements AutoCloseable{
  final UUID owner=UUID.randomUUID(),viewer=UUID.randomUUID(),other=UUID.randomUUID();
  final JdbcTemplate jdbc;final EntityManagerFactory emf;final EntityManager em;final TransactionTemplate tx;
  final StoryRepository rawStories,stories;final StoryViewRepository rawViews,views;final StoryPollVoteRepository rawVotes,votes;final StoryStickerRepository stickers;
  final StoryService storyService;final StoryPollService pollService;
  Fixture(){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);var cfg=new Configuration().addAnnotatedClass(StoryEntity.class).addAnnotatedClass(StoryStickerEntity.class).addAnnotatedClass(StoryViewEntity.class).addAnnotatedClass(StoryPollVoteEntity.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   em=SharedEntityManagerCreator.createSharedEntityManager(emf);var factory=new JpaRepositoryFactory(em);
   rawStories=factory.getRepository(StoryRepository.class);rawViews=factory.getRepository(StoryViewRepository.class);rawVotes=factory.getRepository(StoryPollVoteRepository.class);stickers=factory.getRepository(StoryStickerRepository.class);
   stories=mock(StoryRepository.class,delegatesTo(rawStories));views=mock(StoryViewRepository.class,delegatesTo(rawViews));votes=mock(StoryPollVoteRepository.class,delegatesTo(rawVotes));
   var visibility=mock(StoryVisibility.class);var clock=Clock.fixed(NOW,ZoneOffset.UTC);var props=PropertiesFixture.defaults();var limits=mock(EffectiveLimits.class);when(limits.current()).thenReturn(props.limits());var rate=mock(RateLimiter.class);
   storyService=new StoryService(stories,views,stickers,visibility,mock(StoryProjector.class),mock(MediaAccess.class),mock(SocialGraph.class),mock(PrivacyDecisionService.class),mock(AccountDirectory.class),rate,mock(DomainEventPublisher.class),new SignedCursor(props,clock),props,limits,new ObjectMapper(),clock);
   pollService=new StoryPollService(stories,stickers,votes,visibility,rate,new ObjectMapper(),clock);
  }
  Pair text(){return tx.execute(t->{UUID story=UUID.randomUUID(),sticker=UUID.randomUUID();em.persist(StoryEntity.create(story,owner,StoryKind.TEXT,null,"Fixture",null,Audience.FRIENDS,Duration.ofHours(1),NOW.minusSeconds(1)));em.persist(StoryStickerEntity.of(sticker,story,StoryStickerEntity.StickerKind.POLL,"{\"question\":\"Choose\",\"options\":[\"Tea\",\"Coffee\"]}",0.5,0.5));return new Pair(story,sticker);});}
  StoryPollResults vote(Pair p,UUID actor,int option){return tx.execute(t->pollService.vote(principal(actor),p.story(),p.sticker(),option));}
  void watch(Pair p,UUID actor,boolean completed){tx.executeWithoutResult(t->storyService.markViewed(principal(actor),p.story(),completed));}
  long votesCount(Pair p){return jdbc.queryForObject("SELECT count(*) FROM stories_poll_vote WHERE sticker_id=?",Long.class,p.sticker());}
  long viewRows(Pair p){return jdbc.queryForObject("SELECT count(*) FROM stories_view WHERE story_id=?",Long.class,p.story());}
  long count(Pair p){return jdbc.queryForObject("SELECT view_count FROM stories_story WHERE id=?",Long.class,p.story());}
  boolean completed(Pair p,UUID actor){return Boolean.TRUE.equals(jdbc.queryForObject("SELECT completed FROM stories_view WHERE story_id=? AND viewer_id=?",Boolean.class,p.story(),actor));}
  Held holdPollLookup(Pair p,UUID actor){var held=new Held();doAnswer(c->{var v=rawVotes.find(p.sticker(),actor);held.hold();return v;}).when(votes).find(p.sticker(),actor);return held;}
  void simultaneousViewWrites(Pair p,UUID actor){var b=new CyclicBarrier(2);doAnswer(c->{rendezvous(b);return rawViews.upsertWatch(p.story(),actor,c.getArgument(2),c.getArgument(3));}).when(views).upsertWatch(eq(p.story()),eq(actor),anyBoolean(),any());}
  List<Result> parallelLocked(Held held,java.util.function.Supplier<StoryPollResults> a,java.util.function.Supplier<StoryPollResults> b)throws Exception{
   try(var pool=Executors.newFixedThreadPool(2)){
    var first=pool.submit(()->capture(a));assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
    var pid=new java.util.concurrent.atomic.AtomicInteger();var started=new CountDownLatch(1);
    var second=pool.submit(()->capture(()->tx.execute(t->{pid.set(jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));started.countDown();return b.get();})));
    try{assertThat(started.await(10,TimeUnit.SECONDS)).isTrue();waitLock(pid.get());}finally{held.release.countDown();}
    return List.of(first.get(20,TimeUnit.SECONDS),second.get(20,TimeUnit.SECONDS));
   }
  }
  List<Result> parallel(java.util.function.Supplier<StoryPollResults> a,java.util.function.Supplier<StoryPollResults> b)throws Exception{try(var pool=Executors.newFixedThreadPool(2)){var x=pool.submit(()->capture(a));var y=pool.submit(()->capture(b));return List.of(x.get(25,TimeUnit.SECONDS),y.get(25,TimeUnit.SECONDS));}}
  static Result capture(java.util.function.Supplier<StoryPollResults> s){try{return new Result(s.get(),null);}catch(Throwable e){return new Result(null,e);}}
  void waitLock(int pid)throws Exception{long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);while(System.nanoTime()<deadline){if(jdbc.queryForList("SELECT wait_event_type FROM pg_stat_activity WHERE pid=?",String.class,pid).contains("Lock"))return;Thread.sleep(20);}throw new AssertionError("expected actual PostgreSQL lock wait");}
  public void close(){emf.close();jdbc.update("DELETE FROM stories_story WHERE author_id=?",owner);}
 }
}
