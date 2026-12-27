package com.nexora.stories.domain;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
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
import java.util.function.Supplier;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.AdditionalAnswers.delegatesTo;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class StoryHighlightConcurrencyDbTest {
 static final Instant NOW=Instant.parse("2026-12-27T14:00:00Z");
 @Test void liveStoryCapAllowsOnlyOneConcurrentNinetyNinthSuccess() throws Exception {
  try(var f=new Fixture()){f.seedStories(f.owner,99,true);var held=new Held();
   doAnswer(c->{held.hold();return null;}).when(f.rate).consumeOrThrow(any(),anyString());
   var results=parallel(f,held,()->f.tx.execute(t->f.storyService.create(principal(f.owner),text("One"))),()->f.tx.execute(t->f.storyService.create(principal(f.owner),text("Two"))));
   assertThat(f.storyCount(f.owner)).isEqualTo(100);
   assertOneDomainRefusal(results,ErrorCode.CONFLICT);verify(f.events,times(1)).publish(any());
  }
 }
 @Test void ordinaryConcurrentHighlightCreatesBothAppendDistinctPositions() throws Exception {
  try(var f=new Fixture()){UUID story=f.seedStories(f.owner,1,false).getFirst();var held=f.holdHighlightCount();
   var results=parallel(f,held,()->f.tx.execute(t->f.highlightsService.create(principal(f.owner),highlight("One",story))),()->f.tx.execute(t->f.highlightsService.create(principal(f.owner),highlight("Two",story))));
   assertThat(results).allMatch(r->r.error()==null);
   assertThat(f.highlightPositions()).containsExactly(0,1);
  }
 }
 @Test void highlightCapConcurrentCreateReturnsDomainRefusalNotConstraintFailure() throws Exception {
  try(var f=new Fixture()){UUID story=f.seedStories(f.owner,1,false).getFirst();f.seedHighlights(99);var held=f.holdHighlightCount();
   var results=parallel(f,held,()->f.tx.execute(t->f.highlightsService.create(principal(f.owner),highlight("One",story))),()->f.tx.execute(t->f.highlightsService.create(principal(f.owner),highlight("Two",story))));
   assertThat(f.highlightPositions()).hasSize(100).doesNotHaveDuplicates();
   assertOneDomainRefusal(results,ErrorCode.VALIDATION_FAILED);
  }
 }
 @Test void parallelDistinctHighlightItemsStayUniqueOrderedBelowCap() throws Exception {
  try(var f=new Fixture()){var ids=f.seedStories(f.owner,3,false);UUID h=f.seedHighlights(1).getFirst();f.seedItems(h,List.of(ids.getFirst()));var held=f.holdItems(h);
   var results=parallel(f,held,()->f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h,ids.get(1))),()->f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h,ids.get(2))));
   assertThat(results).allMatch(r->r.error()==null);assertThat(f.itemPositions(h)).containsExactly(0,1,2);
  }
 }
 @Test void parallelDistinctHighlightItemsCannotExceedCap() throws Exception {
  try(var f=new Fixture()){var ids=f.seedStories(f.owner,101,false);UUID h=f.seedHighlights(1).getFirst();f.seedItems(h,ids.subList(0,99));var held=f.holdItems(h);
   var results=parallel(f,held,()->f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h,ids.get(99))),()->f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h,ids.get(100))));
   assertThat(f.itemPositions(h)).hasSize(100).doesNotHaveDuplicates();assertOneDomainRefusal(results,ErrorCode.VALIDATION_FAILED);
  }
 }
 @Test void parallelSameStoryAppendRemainsIdempotent() throws Exception {
  try(var f=new Fixture()){UUID story=f.seedStories(f.owner,1,false).getFirst();UUID h=f.seedHighlights(1).getFirst();var held=f.holdItems(h);
   var results=parallel(f,held,()->f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h,story)),()->f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h,story)));
   assertThat(results).allMatch(r->r.error()==null);assertThat(f.itemPositions(h)).containsExactly(0);
  }
 }
 @Test void ordinaryOwnerAndForeignStoryControls() {
  try(var f=new Fixture()){var own=f.seedStories(f.owner,2,false);UUID foreign=f.seedStories(f.other,1,false).getFirst();
   var h=f.tx.execute(t->f.highlightsService.create(principal(f.owner),highlight("Initial",own.getFirst())));
   assertThat(h.ownerId()).isEqualTo(f.owner);assertThat(h.storyCount()).isOne();
   var after=f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h.id(),own.get(1)));
   assertThat(after.storyCount()).isEqualTo(2);
   assertThat(f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h.id(),own.get(1))).storyCount()).isEqualTo(2);
   assertThat(f.itemPositions(h.id())).containsExactly(0,1);
   assertThatThrownBy(()->f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h.id(),foreign))).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.STORY_NOT_FOUND));
   assertThatThrownBy(()->f.tx.execute(t->f.highlightsService.addStory(principal(f.other),h.id(),foreign))).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.STORY_NOT_FOUND));
   assertThat(f.itemPositions(h.id())).containsExactly(0,1);
  }
 }
 @Test void ordinaryStoryCreationAndOtherOwnerIndependence() {
  try(var f=new Fixture()){
   f.seedStories(f.owner,100,true);
   assertThatThrownBy(()->f.tx.execute(t->f.storyService.create(principal(f.owner),text("Refused")))).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
   assertThat(f.tx.execute(t->f.storyService.create(principal(f.other),text("Allowed"))).authorId()).isEqualTo(f.other);
   assertThat(f.storyCount(f.owner)).isEqualTo(100);assertThat(f.storyCount(f.other)).isOne();
  }
 }
 @Test void reorderWinsThenCreateAppendsToCurrentCompleteOwnerOrder() throws Exception {
  try(var f=new Fixture()){UUID story=f.seedStories(f.owner,1,false).getFirst();var ids=f.seedHighlights(2);var held=f.holdOwnerList();
   var results=parallel(f,held,()->f.tx.execute(t->f.highlightsService.reorder(principal(f.owner),ids.reversed())),()->f.tx.execute(t->f.highlightsService.create(principal(f.owner),highlight("Append",story))));
   assertThat(results).allMatch(r->r.error()==null);
   assertThat(f.highlightPositions()).containsExactly(0,1,2);
   assertThat(f.jdbc.queryForList("SELECT id FROM stories_highlight WHERE owner_id=? ORDER BY position",UUID.class,f.owner)).containsExactly(ids.get(1),ids.getFirst(),((StoryHighlightView)results.get(1).value()).id());
  }
 }
 @Test void deleteWinsThenWaitingAppendCannotRestoreMissingHighlightOrStoryMutation() throws Exception {
  try(var f=new Fixture()){UUID story=f.seedStories(f.owner,1,false).getFirst();UUID h=f.seedHighlights(1).getFirst();f.seedItems(h,List.of(story));var held=f.holdItems(h);
   var results=parallel(f,held,()->{f.tx.executeWithoutResult(t->f.highlightsService.delete(principal(f.owner),h));return true;},()->f.tx.execute(t->f.highlightsService.addStory(principal(f.owner),h,story)));
   assertOneDomainRefusal(results,ErrorCode.STORY_NOT_FOUND);
   assertThat(f.highlightPositions()).isEmpty();assertThat(f.itemPositions(h)).isEmpty();
   assertThat(f.jdbc.queryForObject("SELECT count(*) FROM stories_story WHERE id=?",Integer.class,story)).isOne();
  }
 }
 @Test void removeWinsThenWaitingCoverSelectionCannotReferToRemovedItem() throws Exception {
  try(var f=new Fixture()){var ids=f.seedStories(f.owner,2,false);UUID h=f.seedHighlights(1).getFirst();f.seedItems(h,ids);var held=f.holdItems(h);
   var results=parallel(f,held,()->{f.tx.executeWithoutResult(t->f.highlightsService.removeStory(principal(f.owner),h,ids.getFirst()));return true;},()->f.tx.execute(t->f.highlightsService.update(principal(f.owner),h,new StoryHighlightService.UpdateCommand(null,null,ids.getFirst(),false))));
   assertOneDomainRefusal(results,ErrorCode.VALIDATION_FAILED);
   assertThat(f.itemPositions(h)).containsExactly(0);
   assertThat(f.jdbc.queryForObject("SELECT cover_story_id FROM stories_highlight WHERE id=?",UUID.class,h)).isNull();
  }
 }
 @Test void ownerScopedHighlightLockDoesNotBlockOtherOwner() throws Exception {
  try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
   UUID one=f.seedStories(f.owner,1,false).getFirst(),two=f.seedStories(f.other,1,false).getFirst();var held=f.holdHighlightCount();
   var first=pool.submit(()->f.tx.execute(t->f.highlightsService.create(principal(f.owner),highlight("First",one))));
   try{assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();var other=pool.submit(()->f.tx.execute(t->f.highlightsService.create(principal(f.other),highlight("Other",two))));
    assertThat(other.get(10,TimeUnit.SECONDS).ownerId()).isEqualTo(f.other);
   }finally{held.release.countDown();}
   assertThat(first.get(10,TimeUnit.SECONDS).ownerId()).isEqualTo(f.owner);
  }
 }
 static StoryService.CreateCommand text(String body){return new StoryService.CreateCommand(StoryKind.TEXT,null,body,null,Audience.FRIENDS,List.of());}
 static StoryHighlightService.CreateCommand highlight(String title,UUID story){return new StoryHighlightService.CreateCommand(title,Audience.FRIENDS,List.of(story),null);}
 static NexoraPrincipal principal(UUID id){return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");}
 record Result(Object value,Throwable error){}
 static List<Result> parallel(Fixture f,Held held,Supplier<?> a,Supplier<?> b)throws Exception{
  try(var pool=Executors.newFixedThreadPool(2)){
   var first=pool.submit(()->capture(a));var pid=new AtomicInteger();var start=new CountDownLatch(1);
   assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
   var second=pool.submit(()->capture(()->f.tx.execute(t->{pid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));start.countDown();return b.get();})));
   try{assertThat(start.await(10,TimeUnit.SECONDS)).isTrue();f.awaitLock(pid.get());}finally{held.release.countDown();}
   return List.of(first.get(15,TimeUnit.SECONDS),second.get(15,TimeUnit.SECONDS));
  }
 }
 static Result capture(Supplier<?> action){try{return new Result(action.get(),null);}catch(Throwable t){return new Result(null,t);}}
 static final class Held {
  final AtomicBoolean first=new AtomicBoolean(true);final CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);
  void hold(){if(!first.compareAndSet(true,false))return;entered.countDown();try{if(!release.await(15,TimeUnit.SECONDS))throw new AssertionError("synthetic release timeout");}catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}}
 }
 static void assertOneDomainRefusal(List<Result> results,ErrorCode code){assertThat(results.stream().filter(r->r.error()==null)).hasSize(1);assertThat(results.stream().map(Result::error).filter(Objects::nonNull)).singleElement().isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(code));}
 private static final class Fixture implements AutoCloseable {
  final UUID owner=UUID.randomUUID(),other=UUID.randomUUID();final JdbcTemplate jdbc;final EntityManagerFactory emf;final EntityManager em;final TransactionTemplate tx;
  final StoryRepository stories;final StoryHighlightRepository rawHighlights,highlights;final StoryHighlightItemRepository rawItems,items;
  final StoryService storyService;final StoryHighlightService highlightsService;final RateLimiter rate=mock(RateLimiter.class);final DomainEventPublisher events=mock(DomainEventPublisher.class);
  Fixture(){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);var cfg=new Configuration().addAnnotatedClass(StoryEntity.class).addAnnotatedClass(StoryHighlightEntity.class).addAnnotatedClass(StoryHighlightItemEntity.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   em=SharedEntityManagerCreator.createSharedEntityManager(emf);var factory=new JpaRepositoryFactory(em);
   stories=factory.getRepository(StoryRepository.class);rawHighlights=factory.getRepository(StoryHighlightRepository.class);rawItems=factory.getRepository(StoryHighlightItemRepository.class);
   highlights=mock(StoryHighlightRepository.class,delegatesTo(rawHighlights));items=mock(StoryHighlightItemRepository.class,delegatesTo(rawItems));
   var visibility=mock(StoryVisibility.class);when(visibility.visibleInHighlight(any(),any(),any(),anyList())).thenAnswer(c->c.<List<StoryEntity>>getArgument(3).stream().filter(story->!story.isDeleted()).toList());
   var projector=mock(StoryProjector.class);when(projector.project(any(),any())).thenAnswer(c->{StoryEntity story=c.getArgument(1);return new StoryView(story.getId(),story.getAuthorId(),"fixture","Fixture",null,story.getKind(),null,story.getTextBody(),story.getBackground(),story.getAudience(),List.of(),false,0,0,null,story.getCreatedAt(),story.getExpiresAt(),story.getArchivedAt());});
   var privacy=mock(PrivacyDecisionService.class);var media=mock(MediaAccess.class);var clock=Clock.fixed(NOW,ZoneOffset.UTC);var props=PropertiesFixture.defaults();var limits=mock(EffectiveLimits.class);when(limits.current()).thenReturn(props.limits());
   storyService=new StoryService(stories,mock(StoryViewRepository.class),mock(StoryStickerRepository.class),visibility,projector,media,mock(SocialGraph.class),privacy,mock(AccountDirectory.class),rate,events,new SignedCursor(props,clock),props,limits,new ObjectMapper(),clock);
   highlightsService=new StoryHighlightService(highlights,items,stories,visibility,projector,privacy,media,clock);
  }
  List<UUID> seedStories(UUID actor,int n,boolean live){return tx.execute(t->{List<UUID> ids=new ArrayList<>();for(int i=0;i<n;i++){UUID id=UUID.randomUUID();ids.add(id);em.persist(StoryEntity.create(id,actor,StoryKind.TEXT,null,"Fixture "+i,null,Audience.FRIENDS,Duration.ofHours(1),live?NOW.minusSeconds(1):NOW.minus(Duration.ofDays(2))));}return ids;});}
  List<UUID> seedHighlights(int n){return tx.execute(t->{List<UUID> ids=new ArrayList<>();for(int i=0;i<n;i++){UUID id=UUID.randomUUID();ids.add(id);em.persist(StoryHighlightEntity.create(id,owner,"Fixture "+i,Audience.FRIENDS,null,i,NOW));}return ids;});}
  void seedItems(UUID id,List<UUID> stories){tx.executeWithoutResult(t->{for(int i=0;i<stories.size();i++)em.persist(StoryHighlightItemEntity.of(id,stories.get(i),i,NOW));});}
  long storyCount(UUID id){return jdbc.queryForObject("SELECT count(*) FROM stories_story WHERE author_id=? AND deleted_at IS NULL AND expires_at>?",Long.class,id,NOW.atOffset(ZoneOffset.UTC));}
  List<Integer> highlightPositions(){return jdbc.queryForList("SELECT position FROM stories_highlight WHERE owner_id=? ORDER BY position,id",Integer.class,owner);}
  List<Integer> itemPositions(UUID id){return jdbc.queryForList("SELECT position FROM stories_highlight_item WHERE highlight_id=? ORDER BY position,story_id",Integer.class,id);}
  Held holdHighlightCount(){var held=new Held();doAnswer(c->{long n=rawHighlights.countByOwner(owner);held.hold();return n;}).when(highlights).countByOwner(owner);return held;}
  Held holdItems(UUID id){var held=new Held();doAnswer(c->{var rows=rawItems.findByHighlight(id);held.hold();return rows;}).when(items).findByHighlight(id);return held;}
  Held holdOwnerList(){var held=new Held();doAnswer(c->{var rows=rawHighlights.findByOwner(owner,c.getArgument(1));held.hold();return rows;}).when(highlights).findByOwner(eq(owner),any());return held;}
  void awaitLock(int pid)throws Exception{long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);while(System.nanoTime()<deadline){if(jdbc.queryForList("SELECT wait_event_type FROM pg_stat_activity WHERE pid=?",String.class,pid).contains("Lock"))return;Thread.sleep(20);}throw new AssertionError("expected actual PostgreSQL lock wait");}
  public void close(){emf.close();jdbc.update("DELETE FROM stories_highlight WHERE owner_id IN (?,?)",owner,other);jdbc.update("DELETE FROM stories_story WHERE author_id IN (?,?)",owner,other);}
 }
}
