package com.nexora.shortvideo.domain;

import com.nexora.platform.event.OutboxEvent;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostEvents;
import com.nexora.posts.domain.PostAccessService;
import com.nexora.posts.domain.PostEntity;
import com.nexora.posts.domain.PostVisibility;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.shortvideo.api.ShortVideoView;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.AdditionalAnswers.delegatesTo;
import static com.nexora.shortvideo.domain.ShortVideoCreatorConsistencyDbTest.NOW;
import static com.nexora.shortvideo.domain.ShortVideoCreatorConsistencyDbTest.principal;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class ShortVideoDiscoveryAudienceDbTest {
 @Test void ordinaryOwnReelWidenedToPublicAppearsAfterItsEvent(){
  try(var f=new ShortVideoCreatorConsistencyDbTest.Fixture()){
   var reel=f.publish(f.owner,Audience.FRIENDS);
   assertThat(f.tx.execute(t->f.service.feed(principal(f.owner),10,null)).items()).noneMatch(item->item.id().equals(reel.id()));
   edit(f,reel,Audience.PUBLIC);
   assertThat(f.tx.execute(t->f.service.get(principal(f.owner),reel.id())).audience()).isEqualTo(Audience.PUBLIC);
   refresh(f,handler(f),reel,Audience.FRIENDS,Audience.PUBLIC);
   assertThat(f.itemAudience(reel.id())).isEqualTo(Audience.PUBLIC);
   assertThat(f.tx.execute(t->f.service.feed(principal(f.owner),10,null)).items()).anyMatch(item->item.id().equals(reel.id()));
  }
 }
 @Test void narrowedReelLeavesPublicDiscoveryBeforeItsEventEvenForAuthorizedOwner(){
  try(var f=new ShortVideoCreatorConsistencyDbTest.Fixture()){
   var reel=f.publish(f.owner,Audience.PUBLIC);
   assertThat(f.tx.execute(t->f.service.feed(principal(f.owner),10,null)).items()).anyMatch(item->item.id().equals(reel.id()));
   edit(f,reel,Audience.FRIENDS);
   assertThat(f.tx.execute(t->f.service.get(principal(f.owner),reel.id())).audience()).isEqualTo(Audience.FRIENDS);
   assertThat(f.itemAudience(reel.id())).isEqualTo(Audience.PUBLIC);
   assertThat(f.tx.execute(t->f.service.feed(principal(f.owner),10,null)).items()).noneMatch(item->item.id().equals(reel.id()));
   refresh(f,handler(f),reel,Audience.PUBLIC,Audience.FRIENDS);
   assertThat(f.itemAudience(reel.id())).isEqualTo(Audience.FRIENDS);
  }
 }
 @Test void unchangedPublicAndFriendsOwnReelsMatchDiscovery(){
  try(var f=new ShortVideoCreatorConsistencyDbTest.Fixture()){
   var publicReel=f.publish(f.owner,Audience.PUBLIC);var friendsReel=f.publish(f.owner,Audience.FRIENDS);
   var feed=f.tx.execute(t->f.service.feed(principal(f.owner),10,null));
   assertThat(feed.items()).anyMatch(item->item.id().equals(publicReel.id()));
   assertThat(feed.items()).noneMatch(item->item.id().equals(friendsReel.id()));
  }
 }
 @Test void laterDeliveryOfAnOlderEditReadsTheCurrentCompanionAndPreservesCounters(){
  try(var f=new ShortVideoCreatorConsistencyDbTest.Fixture()){
   var reel=f.publish(f.owner,Audience.PUBLIC);var handler=handler(f);
   edit(f,reel,Audience.FRIENDS);edit(f,reel,Audience.PUBLIC);
   f.tx.executeWithoutResult(t->f.raw.advanceCounters(reel.id(),7,3,2));
   refresh(f,handler,reel,Audience.FRIENDS,Audience.PUBLIC);
   refresh(f,handler,reel,Audience.PUBLIC,Audience.FRIENDS);
   refresh(f,handler,reel,Audience.PUBLIC,Audience.FRIENDS);
   assertThat(f.itemAudience(reel.id())).isEqualTo(Audience.PUBLIC);
   assertThat(f.tx.execute(t->f.raw.findAnyById(reel.id()).orElseThrow()).getViewCount()).isEqualTo(7);
   assertThat(f.tx.execute(t->f.raw.findAnyById(reel.id()).orElseThrow()).getCompletionCount()).isEqualTo(3);
   assertThat(f.tx.execute(t->f.raw.findAnyById(reel.id()).orElseThrow()).getReplayCount()).isEqualTo(2);
  }
 }
 @Test void exactCompanionReadDoesNotTreatAnOrdinaryNonReelPostAsAMirror(){
  try(var f=new ShortVideoCreatorConsistencyDbTest.Fixture()){
   var id=UUID.randomUUID();var reel=f.publish(f.owner,Audience.PUBLIC);var posts=postAccess(f);
   f.tx.executeWithoutResult(t->f.em.persist(PostEntity.publish(id,f.owner,PostEntity.Kind.TEXT,"Fixture",Audience.PUBLIC,PostEntity.ReplySettings.EVERYONE,true,"en",null,NOW)));
   var audience=f.tx.execute(t->posts.currentShortVideoAudience(id,f.owner));
   assertThat(audience).isEmpty();
   refresh(f,handler(f),reel,Audience.FRIENDS,Audience.PUBLIC);
   assertThat(f.itemAudience(reel.id())).isEqualTo(Audience.PUBLIC);
  }
 }
 @Test void mirrorRefreshRereadsCanonicalAudienceAfterItsLockWait() throws Exception {
  try(var f=new ShortVideoCreatorConsistencyDbTest.Fixture()){
   var reel=f.publish(f.owner,Audience.PUBLIC);edit(f,reel,Audience.FRIENDS);
   var raw=postAccess(f);var posts=mock(PostAccess.class,delegatesTo(raw));var firstRead=new CountDownLatch(1);
   doAnswer(c->{var value=raw.currentShortVideoAudience(reel.postId(),f.owner);firstRead.countDown();return value;})
     .when(posts).currentShortVideoAudience(reel.postId(),f.owner);
   var handler=new ShortVideoAudienceHandler(f.raw,posts);
   var held=new CountDownLatch(1);var release=new CountDownLatch(1);var pid=new AtomicInteger();
   try(var pool=Executors.newFixedThreadPool(2)){
    var older=pool.submit(()->f.tx.executeWithoutResult(t->{
     assertThat(f.raw.lockCompanionMirror(reel.postId(),f.owner)).containsExactly(reel.id());held.countDown();
     await(release);f.em.find(PostEntity.class,reel.postId()).changeAudience(Audience.PUBLIC);
    }));
    assertThat(held.await(10,TimeUnit.SECONDS)).isTrue();
    var event=pool.submit(()->f.tx.executeWithoutResult(t->{
     pid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));handler.handle(event(reel,Audience.PUBLIC,Audience.FRIENDS),null);
    }));
    try{
     assertThat(firstRead.await(10,TimeUnit.SECONDS)).isTrue();
     long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);boolean waiting=false;
     while(System.nanoTime()<deadline){if(f.jdbc.queryForList("SELECT wait_event_type FROM pg_stat_activity WHERE pid=?",String.class,pid.get()).contains("Lock")){waiting=true;break;}Thread.sleep(20);}
     assertThat(waiting).as("actual PostgreSQL mirror row wait").isTrue();
    }finally{release.countDown();}
    older.get(20,TimeUnit.SECONDS);event.get(20,TimeUnit.SECONDS);
   }
   assertThat(f.itemAudience(reel.id())).isEqualTo(Audience.PUBLIC);
  }
 }
 private static PostAccess postAccess(ShortVideoCreatorConsistencyDbTest.Fixture f){
  var factory=new JpaRepositoryFactory(f.em);
  return new PostAccessService(factory.getRepository(PostRepository.class),mock(PostEntityRefRepository.class),mock(PostVisibility.class));
 }
 private static ShortVideoAudienceHandler handler(ShortVideoCreatorConsistencyDbTest.Fixture f){return new ShortVideoAudienceHandler(f.raw,postAccess(f));}
 private static void edit(ShortVideoCreatorConsistencyDbTest.Fixture f,ShortVideoView reel,Audience audience){f.tx.executeWithoutResult(t->f.em.find(PostEntity.class,reel.postId()).changeAudience(audience));}
 private static void refresh(ShortVideoCreatorConsistencyDbTest.Fixture f,ShortVideoAudienceHandler handler,ShortVideoView reel,Audience previous,Audience next){f.tx.executeWithoutResult(t->handler.handle(event(reel,previous,next),null));}
 private static OutboxEvent event(ShortVideoView reel,Audience previous,Audience next){
  var change=new PostEvents.PostAudienceChanged(UUID.randomUUID(),reel.postId(),reel.authorId(),previous,next,NOW);
  return new OutboxEvent(change.eventId(),change.aggregateType(),change.aggregateId(),change.eventType(),1,"{}",change.actorId(),null,NOW);
 }
 private static void await(CountDownLatch latch){try{if(!latch.await(15,TimeUnit.SECONDS))throw new AssertionError("fixture release timeout");}catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}}
}
