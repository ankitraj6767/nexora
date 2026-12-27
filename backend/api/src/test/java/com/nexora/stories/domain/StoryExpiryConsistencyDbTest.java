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
import java.util.concurrent.atomic.AtomicInteger;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.AdditionalAnswers.delegatesTo;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class StoryExpiryConsistencyDbTest {
 static final Instant NOW=Instant.parse("2026-12-27T15:00:00Z");
 @Test void newlyHighlightedPhotoKeepsAttachmentWhenArchiveWasAlreadySelected() throws Exception {
  try(var f=new Fixture()){
   var pair=f.photo(NOW.minus(Duration.ofDays(10)));UUID h=f.highlight(null);var held=f.holdHighlightedSnapshot();
   f.overlapLocked(held,f::archive,()->f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h,pair.story())));
   assertThat(f.archived(pair.story())).isTrue();assertThat(f.itemCount(h)).isOne();assertThat(f.attachment(pair.asset())).isEqualTo(pair.story());
  }
 }
 @Test void lastHighlightRemovalAndArchiveReleaseTheUnneededAttachment() throws Exception {
  try(var f=new Fixture()){
   var pair=f.photo(NOW.minus(Duration.ofDays(10)));UUID h=f.highlight(pair.story());var held=f.holdHighlightedSnapshot();
   f.overlapLocked(held,f::archive,()->f.tx.executeWithoutResult(t->f.highlightsService.removeStory(principal(f.owner),h,pair.story())));
   assertThat(f.archived(pair.story())).isTrue();assertThat(f.itemCount(h)).isZero();assertThat(f.attachment(pair.asset())).isNull();
  }
 }
 @Test void ownerDeleteRemainsDeletedWhenArchiveCandidateWasAlreadySelected() throws Exception {
  try(var f=new Fixture()){
   var pair=f.photo(NOW.minus(Duration.ofDays(10)));var held=f.holdHighlightedSnapshot();
   f.overlapLocked(held,f::archive,()->f.tx.executeWithoutResult(t->f.storyService.delete(principal(f.owner),pair.story())));
   assertThat(f.deleted(pair.story())).isTrue();assertThat(f.attachment(pair.asset())).isNull();
   verify(f.events,times(1)).publish(any());
  }
 }
 @Test void ordinaryConcurrentSameOwnerDeletePublishesExactlyOnce() throws Exception {
  try(var f=new Fixture()){
   var pair=f.photo(NOW.minus(Duration.ofHours(2)));var held=new Held();
   doAnswer(c->{var row=f.rawStories.findAnyById(pair.story());held.hold();return row;}).when(f.stories).findAnyById(pair.story());
   Runnable delete=()->f.tx.executeWithoutResult(t->f.storyService.delete(principal(f.owner),pair.story()));
   f.overlapLocked(held,delete,delete);
   assertThat(f.deleted(pair.story())).isTrue();assertThat(f.attachment(pair.asset())).isNull();verify(f.events,times(1)).publish(any());
  }
 }
 @Test void sequentialArchiveKeepsHighlightedAndReleasesUnhighlightedAttachments(){
  try(var f=new Fixture()){
   var keep=f.photo(NOW.minus(Duration.ofDays(10)));var drop=f.photo(NOW.minus(Duration.ofDays(11)));f.highlight(keep.story());
   f.archive();
   assertThat(f.archived(keep.story())).isTrue();assertThat(f.attachment(keep.asset())).isEqualTo(keep.story());
   assertThat(f.archived(drop.story())).isTrue();assertThat(f.attachment(drop.asset())).isNull();
   verifyNoInteractions(f.storage);
  }
 }
 @Test void sequentialDeleteForeignRefusalAndSameOwnerIdempotence(){
  try(var f=new Fixture()){
   var pair=f.photo(NOW.minus(Duration.ofHours(2)));
   assertThatThrownBy(()->f.tx.executeWithoutResult(t->f.storyService.delete(principal(f.other),pair.story()))).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.STORY_NOT_FOUND));
   assertThat(f.deleted(pair.story())).isFalse();assertThat(f.attachment(pair.asset())).isEqualTo(pair.story());
   f.tx.executeWithoutResult(t->f.storyService.delete(principal(f.owner),pair.story()));
   f.tx.executeWithoutResult(t->f.storyService.delete(principal(f.owner),pair.story()));
   assertThat(f.deleted(pair.story())).isTrue();assertThat(f.attachment(pair.asset())).isNull();verify(f.events,times(1)).publish(any());verifyNoInteractions(f.storage);
  }
 }
 @Test void exactArchiveBoundaryKeepsEqualityAndArchivesOnlyStrictlyOlder(){
  try(var f=new Fixture()){
   Instant created=NOW.minus(StoryEntity.AUTHOR_WINDOW).minus(Duration.ofHours(1));
   var exact=f.photo(created);var older=f.photo(created.minusSeconds(1));f.archive();
   assertThat(f.archived(exact.story())).isFalse();assertThat(f.attachment(exact.asset())).isEqualTo(exact.story());
   assertThat(f.archived(older.story())).isTrue();assertThat(f.attachment(older.asset())).isNull();
  }
 }
 @Test void ownerDeleteBeforeArchiveLocksIsNotRewritten() throws Exception {
  try(var f=new Fixture()){
   var pair=f.photo(NOW.minus(Duration.ofDays(10)));var held=f.holdCandidateSelection();
   f.overlap(held,f::archive,()->f.tx.executeWithoutResult(t->f.storyService.delete(principal(f.owner),pair.story())));
   assertThat(f.deleted(pair.story())).isTrue();assertThat(f.archived(pair.story())).isFalse();
   assertThat(f.attachment(pair.asset())).isNull();verify(f.events,times(1)).publish(any());
  }
 }
 @Test void highlightAddedBeforeArchiveLocksIsKept() throws Exception {
  try(var f=new Fixture()){
   var pair=f.photo(NOW.minus(Duration.ofDays(10)));UUID h=f.highlight(null);var held=f.holdCandidateSelection();
   f.overlap(held,f::archive,()->f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h,pair.story())));
   assertThat(f.archived(pair.story())).isTrue();assertThat(f.itemCount(h)).isOne();assertThat(f.attachment(pair.asset())).isEqualTo(pair.story());
  }
 }
 @Test void lastHighlightRemovedBeforeArchiveLocksReleasesAsset() throws Exception {
  try(var f=new Fixture()){
   var pair=f.photo(NOW.minus(Duration.ofDays(10)));UUID h=f.highlight(pair.story());var held=f.holdCandidateSelection();
   f.overlap(held,f::archive,()->f.tx.executeWithoutResult(t->f.highlightsService.removeStory(principal(f.owner),h,pair.story())));
   assertThat(f.archived(pair.story())).isTrue();assertThat(f.itemCount(h)).isZero();assertThat(f.attachment(pair.asset())).isNull();
  }
 }
 static NexoraPrincipal principal(UUID id){return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");}
 record Pair(UUID story,UUID asset){}
 static final class Held {final AtomicBoolean first=new AtomicBoolean(true);final CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);void hold(){if(!first.compareAndSet(true,false))return;entered.countDown();try{if(!release.await(15,TimeUnit.SECONDS))throw new AssertionError("synthetic release timeout");}catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}}}
 static final class Fixture implements AutoCloseable{
  final UUID owner=UUID.randomUUID(),other=UUID.randomUUID();final JdbcTemplate jdbc;final EntityManagerFactory emf;final EntityManager em;final TransactionTemplate tx;
  final StoryRepository rawStories,stories;final StoryHighlightRepository highlights;final StoryHighlightItemRepository rawItems,items;final MediaAssetRepository assets;
  final StoryService storyService;final StoryHighlightService highlightsService;final StoryExpiryWorker worker;
  final DomainEventPublisher events=mock(DomainEventPublisher.class);final ObjectStoragePort storage=mock(ObjectStoragePort.class);
  Fixture(){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);var cfg=new Configuration().addAnnotatedClass(StoryEntity.class).addAnnotatedClass(StoryHighlightEntity.class).addAnnotatedClass(StoryHighlightItemEntity.class).addAnnotatedClass(MediaAssetEntity.class).addAnnotatedClass(MediaVariantEntity.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   em=SharedEntityManagerCreator.createSharedEntityManager(emf);var factory=new JpaRepositoryFactory(em);
   rawStories=factory.getRepository(StoryRepository.class);highlights=factory.getRepository(StoryHighlightRepository.class);rawItems=factory.getRepository(StoryHighlightItemRepository.class);assets=factory.getRepository(MediaAssetRepository.class);
   stories=mock(StoryRepository.class,delegatesTo(rawStories));items=mock(StoryHighlightItemRepository.class,delegatesTo(rawItems));
   var visibility=mock(StoryVisibility.class);when(visibility.visibleInHighlight(any(),any(),any(),anyList())).thenAnswer(c->c.<List<StoryEntity>>getArgument(3).stream().filter(story->!story.isDeleted()).toList());
   var projector=mock(StoryProjector.class);var privacy=mock(PrivacyDecisionService.class);var clock=Clock.fixed(NOW,ZoneOffset.UTC);var props=PropertiesFixture.defaults();var limits=mock(EffectiveLimits.class);when(limits.current()).thenReturn(props.limits());
   var media=new MediaService(assets,mock(MediaVariantRepository.class),mock(UploadTicketRepository.class),storage,mock(RateLimiter.class),clock,props,limits,mock(VideoTranscoder.class),mock(HlsService.class),mock(AttachmentLimits.class),mock(CaptionRepository.class),mock(CaptionProperties.class));
   storyService=new StoryService(stories,mock(StoryViewRepository.class),mock(StoryStickerRepository.class),visibility,projector,media,mock(SocialGraph.class),privacy,mock(AccountDirectory.class),mock(RateLimiter.class),events,new SignedCursor(props,clock),props,limits,new ObjectMapper(),clock);
   highlightsService=new StoryHighlightService(highlights,items,stories,visibility,projector,privacy,media,clock);
   worker=new StoryExpiryWorker(stories,items,media,events,manager,clock);
  }
  Pair photo(Instant created){return tx.execute(t->{UUID story=UUID.randomUUID(),asset=UUID.randomUUID();var a=MediaAssetEntity.pending(asset,owner,MediaAssetEntity.Kind.IMAGE,owner+"/"+asset+"/original.png","image/png",128,created);a.markUploaded(128,created);a.markReady(created);a.attachTo(MediaAssetEntity.AttachmentType.STORY,story);em.persist(a);em.persist(StoryEntity.create(story,owner,StoryKind.PHOTO,asset,null,null,Audience.FRIENDS,Duration.ofHours(1),created));return new Pair(story,asset);});}
  UUID highlight(UUID story){return tx.execute(t->{UUID h=UUID.randomUUID();em.persist(StoryHighlightEntity.create(h,owner,"Fixture",Audience.FRIENDS,null,0,NOW));em.flush();if(story!=null)em.persist(StoryHighlightItemEntity.of(h,story,0,NOW));return h;});}
  void archive(){tx.executeWithoutResult(t->worker.archiveOld());}
  boolean archived(UUID story){return Boolean.TRUE.equals(jdbc.queryForObject("SELECT archived_at IS NOT NULL FROM stories_story WHERE id=?",Boolean.class,story));}
  boolean deleted(UUID story){return Boolean.TRUE.equals(jdbc.queryForObject("SELECT deleted_at IS NOT NULL FROM stories_story WHERE id=?",Boolean.class,story));}
  UUID attachment(UUID asset){return jdbc.queryForObject("SELECT attached_to_id FROM media_asset WHERE id=?",UUID.class,asset);}
  int itemCount(UUID h){return jdbc.queryForObject("SELECT count(*) FROM stories_highlight_item WHERE highlight_id=?",Integer.class,h);}
  Held holdHighlightedSnapshot(){var held=new Held();doAnswer(c->{var result=rawItems.findHighlightedAmong(c.getArgument(0));held.hold();return result;}).when(items).findHighlightedAmong(anyCollection());return held;}
  void overlap(Held held,Runnable first,Runnable second)throws Exception{try(var pool=Executors.newFixedThreadPool(2)){var running=pool.submit(first);try{assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();var other=pool.submit(second);other.get(10,TimeUnit.SECONDS);}finally{held.release.countDown();}running.get(15,TimeUnit.SECONDS);}}
  Held holdCandidateSelection(){var held=new Held();doAnswer(c->{var result=rawStories.findArchivable(c.getArgument(0),c.getArgument(1));held.hold();return result;}).when(stories).findArchivable(any(),any());return held;}
  void overlapLocked(Held held,Runnable first,Runnable second)throws Exception{
   try(var pool=Executors.newFixedThreadPool(2)){
    var running=pool.submit(first);var pid=new AtomicInteger();var start=new CountDownLatch(1);
    assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
    var other=pool.submit(()->tx.executeWithoutResult(t->{pid.set(jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));start.countDown();second.run();}));
    try{
     assertThat(start.await(10,TimeUnit.SECONDS)).isTrue();
     long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);boolean locked=false;
     while(System.nanoTime()<deadline){if(jdbc.queryForList("SELECT wait_event_type FROM pg_stat_activity WHERE pid=?",String.class,pid.get()).contains("Lock")){locked=true;break;}Thread.sleep(20);}
     assertThat(locked).as("actual PostgreSQL owner lifecycle lock wait").isTrue();
    }finally{held.release.countDown();}
    running.get(15,TimeUnit.SECONDS);other.get(15,TimeUnit.SECONDS);
   }
  }
  public void close(){emf.close();jdbc.update("DELETE FROM stories_highlight WHERE owner_id=?",owner);jdbc.update("DELETE FROM stories_story WHERE author_id=?",owner);jdbc.update("DELETE FROM media_asset WHERE owner_id=?",owner);}
 }
}
