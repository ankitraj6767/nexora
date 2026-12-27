package com.nexora.shortvideo.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostComposition;
import com.nexora.posts.domain.PostEntity;
import com.nexora.privacy.api.Audience;
import com.nexora.shortvideo.api.ShortVideoEvents;
import com.nexora.shortvideo.api.WatchEventType;
import com.nexora.shortvideo.infrastructure.*;
import com.nexora.socialgraph.api.SocialGraph;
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
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.mockito.AdditionalAnswers.delegatesTo;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class ShortVideoWatchJourneyDbTest {
 static final Instant NOW=Instant.parse("2026-12-27T15:00:00Z");
 @Test void ordinaryRepeatedCountedBatchFromSameViewerCountsOnce() throws Exception {
  try(var f=new Fixture()){
   var held=f.holdRecent(f.viewer);
   var out=f.parallelLocked(held,()->f.watch(f.viewer,List.of(start()),null),()->f.watch(f.viewer,List.of(start()),null));
   assertThat(out).allSatisfy(r->assertThat(r.failure()).isNull());
   assertThat(out.stream().mapToInt(Result::accepted).sum()).isOne();
   assertThat(f.count()).isOne();assertThat(f.eventCount("START")).isOne();
  }
 }
 @Test void ordinaryTwoDistinctStartsCrossMilestoneExactlyOnceFromNinetyEight() throws Exception {
  try(var f=new Fixture()){
   f.seedCount(98);f.simultaneousItemRead();
   var out=f.parallel(()->f.watch(f.viewer,List.of(start()),null),()->f.watch(f.other,List.of(start()),null));
   assertThat(out).allSatisfy(r->assertThat(r.failure()).isNull());
   assertThat(f.count()).isEqualTo(100);assertThat(f.milestones()).isOne();
  }
 }
 @Test void ordinaryTwoDistinctStartsDoNotDuplicateMilestoneFromNinetyNine() throws Exception {
  try(var f=new Fixture()){
   f.seedCount(99);f.simultaneousItemRead();
   var out=f.parallel(()->f.watch(f.viewer,List.of(start()),null),()->f.watch(f.other,List.of(start()),null));
   assertThat(out).allSatisfy(r->assertThat(r.failure()).isNull());
   assertThat(f.count()).isEqualTo(101);assertThat(f.milestones()).isOne();
  }
 }
 @Test void twoOrdinaryFirstResumeWritesKeepOneRowAndBothSucceed() throws Exception {
  try(var f=new Fixture()){
   var held=new Held();
   doAnswer(c->{var row=f.rawProgress.find(f.item,f.viewer);held.hold();return row;}).when(f.progress).find(f.item,f.viewer);
   var out=f.parallelLocked(held,()->f.watch(f.viewer,List.of(),120),()->f.watch(f.viewer,List.of(),300));
   assertThat(out).allSatisfy(r->assertThat(r.failure()).isNull());
   assertThat(f.progressCount()).isOne();assertThat(f.position(f.viewer)).isIn(120,300);
  }
 }
 @Test void ordinaryOwnerDeleteRetainsCommittedCreatorCounters() throws Exception {
  try(var f=new Fixture()){
   var held=new CountDownLatch(1);var release=new CountDownLatch(1);var once=new AtomicBoolean(true);
   doAnswer(c->{var row=f.rawItems.findAnyById(f.item);if(once.compareAndSet(true,false)){held.countDown();await(release);}return row;}).when(f.items).findAnyById(f.item);
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(()->f.tx.executeWithoutResult(t->f.service.delete(principal(f.owner),f.item)));
    assertThat(held.await(10,TimeUnit.SECONDS)).isTrue();
    try{var b=pool.submit(()->f.watch(f.viewer,List.of(start()),null));assertThat(b.get(10,TimeUnit.SECONDS)).isOne();}finally{release.countDown();}
    a.get(20,TimeUnit.SECONDS);
   }
   assertThat(f.deleted()).isTrue();assertThat(f.count()).isOne();assertThat(f.eventCount("START")).isOne();
   assertThat(f.tx.execute(t->f.em.find(PostEntity.class,f.post)).isDeleted()).isTrue();
  }
 }
 @Test void sequentialOrdinaryRetryAndBackwardsResumeControls(){
  try(var f=new Fixture()){
   assertThat(f.watch(f.viewer,List.of(start()),400)).isOne();
   assertThat(f.watch(f.viewer,List.of(start()),200)).isZero();
   assertThat(f.count()).isOne();assertThat(f.eventCount("START")).isOne();assertThat(f.position(f.viewer)).isEqualTo(200);
  }
 }
 @Test void authorPreviewTelemetryDoesNotChangePublicCounts(){
  try(var f=new Fixture()){
   assertThat(f.watch(f.owner,List.of(start()),200)).isOne();
   assertThat(f.count()).isZero();assertThat(f.eventCount("START")).isOne();assertThat(f.position(f.owner)).isEqualTo(200);assertThat(f.milestones()).isZero();
  }
 }
 @Test void unrelatedViewerCanWatchWhileOwnRetryStateIsHeld() throws Exception {
  try(var f=new Fixture()){
   var held=f.holdRecent(f.viewer);
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(()->f.watch(f.viewer,List.of(start()),300));assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
    try{var b=pool.submit(()->f.watch(f.other,List.of(start()),200));assertThat(b.get(10,TimeUnit.SECONDS)).isOne();}finally{held.release.countDown();}
    assertThat(a.get(20,TimeUnit.SECONDS)).isOne();
   }
   assertThat(f.count()).isEqualTo(2);assertThat(f.eventCount("START")).isEqualTo(2);
  }
 }
 @Test void ownerDeleteBeforeCountRollsBackInterruptedOrdinaryWatch() throws Exception {
  try(var f=new Fixture()){
   var held=f.holdRecent(f.viewer);
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(()->Fixture.capture(()->f.watch(f.viewer,List.of(start()),200)));
    assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
    try{var b=pool.submit(()->f.tx.executeWithoutResult(t->f.service.delete(principal(f.owner),f.item)));b.get(10,TimeUnit.SECONDS);}finally{held.release.countDown();}
    assertThat(a.get(20,TimeUnit.SECONDS).failure()).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
   }
   assertThat(f.deleted()).isTrue();assertThat(f.count()).isZero();assertThat(f.eventCount("START")).isZero();assertThat(f.progressCount()).isZero();assertThat(f.milestones()).isZero();
  }
 }
 @Test void concurrentOrdinaryOwnerDeletesRetireCompanionOnce() throws Exception {
  try(var f=new Fixture()){
   var held=new Held();doAnswer(c->{var row=f.rawItems.findAnyById(f.item);held.hold();return row;}).when(f.items).findAnyById(f.item);
   Runnable delete=()->f.tx.executeWithoutResult(t->f.service.delete(principal(f.owner),f.item));
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(delete);assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
    try{pool.submit(delete).get(10,TimeUnit.SECONDS);}finally{held.release.countDown();}
    a.get(20,TimeUnit.SECONDS);
   }
   delete.run();assertThat(f.deleted()).isTrue();verify(f.posts,times(1)).deleteCompanion(any(),eq(f.post));
  }
 }
 @Test void countedKindsRemainDeduplicatedAndOtherTelemetryIsRecorded(){
  try(var f=new Fixture()){
   var batch=List.of(start(),new ShortVideoService.WatchCommand(WatchEventType.COMPLETE,1000,1f,null,true,false),new ShortVideoService.WatchCommand(WatchEventType.REPLAY,1000,1f,(short)1,true,false),new ShortVideoService.WatchCommand(WatchEventType.IMPRESSION,0,0f,null,true,false));
   assertThat(f.watch(f.viewer,batch,null)).isEqualTo(4);assertThat(f.watch(f.viewer,batch,null)).isOne();
   assertThat(f.count()).isOne();assertThat(f.eventCount("COMPLETE")).isOne();assertThat(f.eventCount("REPLAY")).isOne();assertThat(f.eventCount("IMPRESSION")).isEqualTo(2);
   var counters=f.tx.execute(t->f.rawItems.findAnyById(f.item).orElseThrow());
   assertThat(counters.getCompletionCount()).isOne();assertThat(counters.getReplayCount()).isOne();
  }
 }
 static final class Held {
  final AtomicBoolean first=new AtomicBoolean(true);final CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);
  void hold(){if(first.compareAndSet(true,false)){entered.countDown();await(release);}}
 }
 static ShortVideoService.WatchCommand start(){return new ShortVideoService.WatchCommand(WatchEventType.START,0,0f,null,true,false);}
 static NexoraPrincipal principal(UUID id){return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");}
 static void await(CountDownLatch l){try{if(!l.await(15,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}}
 static void rendezvous(CyclicBarrier b){try{b.await(10,TimeUnit.SECONDS);}catch(Exception e){throw new AssertionError("fixture barrier",e);}}
 record Result(int accepted,Throwable failure){}
 static final class Fixture implements AutoCloseable {
  final UUID owner=UUID.randomUUID(),viewer=UUID.randomUUID(),other=UUID.randomUUID(),item=UUID.randomUUID(),post=UUID.randomUUID();
  final JdbcTemplate jdbc;final EntityManagerFactory emf;final EntityManager em;final TransactionTemplate tx;
  final ShortVideoRepository rawItems,items;final WatchEventRepository rawEvents,watchEvents;final WatchProgressRepository rawProgress,progress;
  final ShortVideoService service;final PostComposition posts;
  Fixture(){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);var cfg=new Configuration().addAnnotatedClass(ShortVideoEntity.class).addAnnotatedClass(PostEntity.class).addAnnotatedClass(WatchEventEntity.class).addAnnotatedClass(WatchProgressEntity.class).addAnnotatedClass(OutboxEvent.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   em=SharedEntityManagerCreator.createSharedEntityManager(emf);var factory=new JpaRepositoryFactory(em);rawItems=factory.getRepository(ShortVideoRepository.class);rawEvents=factory.getRepository(WatchEventRepository.class);rawProgress=factory.getRepository(WatchProgressRepository.class);
   items=mock(ShortVideoRepository.class,delegatesTo(rawItems));watchEvents=mock(WatchEventRepository.class,delegatesTo(rawEvents));progress=mock(WatchProgressRepository.class,delegatesTo(rawProgress));
   var props=PropertiesFixture.defaults();var clock=Clock.fixed(NOW,ZoneOffset.UTC);var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),new PlatformConfiguration().nexoraObjectMapper(),clock);
   posts=mock(PostComposition.class);doAnswer(c->{em.find(PostEntity.class,post).softDelete(NOW);return null;}).when(posts).deleteCompanion(any(),eq(post));
   service=new ShortVideoService(items,watchEvents,progress,mock(ShortVideoVisibility.class),mock(ShortVideoProjector.class),posts,mock(SocialGraph.class),mock(RateLimiter.class),events,new SignedCursor(props,clock),props,clock);
   tx.executeWithoutResult(t->{em.persist(PostEntity.publish(post,owner,PostEntity.Kind.SHORT_VIDEO,"Fixture",Audience.PUBLIC,PostEntity.ReplySettings.EVERYONE,true,"en",null,NOW));var row=ShortVideoEntity.publish(item,owner,UUID.randomUUID(),null,"Fixture",1000,Audience.PUBLIC,NOW);row.attachPost(post);em.persist(row);});
  }
  int watch(UUID actor,List<ShortVideoService.WatchCommand> batch,Integer position){return tx.execute(t->service.recordWatch(principal(actor),item,batch,position));}
  void seedCount(long n){tx.executeWithoutResult(t->rawItems.advanceCounters(item,n,0,0));}
  void simultaneousItemRead(){var barrier=new CyclicBarrier(2);doAnswer(c->{var row=rawItems.findAnyById(item);rendezvous(barrier);return row;}).when(items).findAnyById(item);}
  long count(){return jdbc.queryForObject("SELECT view_count FROM shortvideo_item WHERE id=?",Long.class,item);}
  long eventCount(String type){return jdbc.queryForObject("SELECT count(*) FROM shortvideo_watch_event WHERE item_id=? AND event=?",Long.class,item,type);}
  long milestones(){return jdbc.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE aggregate_id=? AND event_type=?",Long.class,item,ShortVideoEvents.WatchMilestoneReached.TYPE);}
  long progressCount(){return jdbc.queryForObject("SELECT count(*) FROM shortvideo_progress WHERE item_id=?",Long.class,item);}
  int position(UUID actor){return jdbc.queryForObject("SELECT position_ms FROM shortvideo_progress WHERE item_id=? AND viewer_id=?",Integer.class,item,actor);}
  boolean deleted(){return Boolean.TRUE.equals(jdbc.queryForObject("SELECT deleted_at IS NOT NULL FROM shortvideo_item WHERE id=?",Boolean.class,item));}
  Held holdRecent(UUID who){var held=new Held();doAnswer(c->{long n=rawEvents.countRecent(item,who,"START",c.getArgument(3));held.hold();return n;}).when(watchEvents).countRecent(eq(item),eq(who),eq("START"),any());return held;}
  List<Result> parallelLocked(Held held,java.util.function.IntSupplier a,java.util.function.IntSupplier b)throws Exception{
   try(var pool=Executors.newFixedThreadPool(2)){
    var first=pool.submit(()->capture(a));assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
    var pid=new java.util.concurrent.atomic.AtomicInteger();var started=new CountDownLatch(1);
    var second=pool.submit(()->capture(()->tx.execute(t->{pid.set(jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));started.countDown();return b.getAsInt();})));
    try{assertThat(started.await(10,TimeUnit.SECONDS)).isTrue();long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);boolean waiting=false;while(System.nanoTime()<deadline){if(jdbc.queryForList("SELECT wait_event_type FROM pg_stat_activity WHERE pid=?",String.class,pid.get()).contains("Lock")){waiting=true;break;}Thread.sleep(20);}assertThat(waiting).as("actual PostgreSQL viewer lock wait").isTrue();}finally{held.release.countDown();}
    return List.of(first.get(20,TimeUnit.SECONDS),second.get(20,TimeUnit.SECONDS));
   }
  }
  List<Result> parallel(java.util.function.IntSupplier a,java.util.function.IntSupplier b)throws Exception{try(var pool=Executors.newFixedThreadPool(2)){var x=pool.submit(()->capture(a));var y=pool.submit(()->capture(b));return List.of(x.get(25,TimeUnit.SECONDS),y.get(25,TimeUnit.SECONDS));}}
  static Result capture(java.util.function.IntSupplier s){try{return new Result(s.getAsInt(),null);}catch(Throwable t){return new Result(-1,t);}}
  public void close(){emf.close();jdbc.update("DELETE FROM platform_outbox_event WHERE aggregate_id=?",item);jdbc.update("DELETE FROM shortvideo_watch_event WHERE item_id=?",item);jdbc.update("DELETE FROM shortvideo_progress WHERE item_id=?",item);jdbc.update("DELETE FROM shortvideo_item WHERE id=?",item);jdbc.update("DELETE FROM posts_post WHERE id=?",post);}
 }
}
