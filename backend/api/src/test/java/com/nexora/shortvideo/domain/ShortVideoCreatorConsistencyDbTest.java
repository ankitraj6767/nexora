package com.nexora.shortvideo.domain;

import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostComposition;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.posts.api.PostView;
import com.nexora.posts.domain.PostEntity;
import com.nexora.privacy.api.Audience;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.shortvideo.api.ShortVideoView;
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
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.AdditionalAnswers.delegatesTo;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class ShortVideoCreatorConsistencyDbTest {
 static final Instant NOW=Instant.parse("2026-12-27T15:00:00Z");
 @Test void twoOrdinaryOwnPublicationsRespectExistingDailyCap() throws Exception {
  try(var f=new Fixture()){
   f.seed(f.owner,29);var held=f.holdCount(f.owner);
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(()->capture(()->f.publish(f.owner,Audience.PUBLIC)));assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
    var pid=new java.util.concurrent.atomic.AtomicInteger();var started=new CountDownLatch(1);
    var b=pool.submit(()->capture(()->f.tx.execute(t->{pid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));started.countDown();return f.publish(f.owner,Audience.PUBLIC);})));
    try{assertThat(started.await(10,TimeUnit.SECONDS)).isTrue();f.waitLock(pid.get());}finally{held.release.countDown();}
    var outcomes=List.of(a.get(20,TimeUnit.SECONDS),b.get(20,TimeUnit.SECONDS));
    assertThat(f.itemCount(f.owner)).isEqualTo(30);assertThat(f.postCount(f.owner)).isEqualTo(30);
    assertThat(outcomes.stream().filter(r->r.failure()==null)).hasSize(1);
    assertThat(outcomes.stream().map(Result::failure).filter(Objects::nonNull)).singleElement().isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
   }
  }
 }
 @Test void sequentialOrdinaryPublicationAndRefusal(){
  try(var f=new Fixture()){
   f.seed(f.owner,29);
   var out=f.publish(f.owner,Audience.PUBLIC);assertThat(out.audience()).isEqualTo(Audience.PUBLIC);
   assertThat(out.authorId()).isEqualTo(f.owner);assertThat(out.postId()).isNotNull();
   assertThatThrownBy(()->f.publish(f.owner,Audience.PUBLIC)).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
   assertThat(f.itemCount(f.owner)).isEqualTo(30);assertThat(f.postCount(f.owner)).isEqualTo(30);
   assertThat(f.publish(f.other,Audience.PUBLIC).authorId()).isEqualTo(f.other);
  }
 }
 @Test void ownPublicationReceiptReflectsCompanionEffectiveAudience(){
  try(var f=new Fixture()){
   f.ceiling=Audience.FRIENDS;
   var out=f.publish(f.owner,Audience.PUBLIC);
   assertThat(f.companionAudience(out.postId())).isEqualTo(Audience.FRIENDS);
   assertThat(out.audience()).isEqualTo(Audience.FRIENDS);
   assertThat(f.itemAudience(out.id())).isEqualTo(Audience.FRIENDS);
  }
 }
 @Test void ownCurrentDetailReflectsCompanionAudienceAfterEdit(){
  try(var f=new Fixture()){
   var out=f.publish(f.owner,Audience.PUBLIC);
   f.tx.executeWithoutResult(t->f.em.find(PostEntity.class,out.postId()).changeAudience(Audience.FRIENDS));
   var read=f.tx.execute(t->f.service.get(principal(f.owner),out.id()));
   assertThat(read.audience()).isEqualTo(Audience.FRIENDS);
  }
 }
 @Test void ownCaptionReceiptAlreadyUsesCurrentCompanionBody(){
  try(var f=new Fixture()){
   var out=f.publish(f.owner,Audience.PUBLIC);
   assertThat(out.caption()).isEqualTo("Synthetic caption");
   assertThat(f.tx.execute(t->f.service.get(principal(f.owner),out.id())).caption()).isEqualTo("Synthetic caption");
  }
 }
 @Test void unrelatedAuthorsKeepIndependentPublicationBudgets() throws Exception {
  try(var f=new Fixture()){
   f.seed(f.owner,29);var held=f.holdCount(f.owner);
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(()->f.publish(f.owner,Audience.PUBLIC));assertThat(held.entered.await(10,TimeUnit.SECONDS)).isTrue();
    try{var b=pool.submit(()->f.publish(f.other,Audience.PUBLIC));assertThat(b.get(10,TimeUnit.SECONDS).authorId()).isEqualTo(f.other);}finally{held.release.countDown();}
    assertThat(a.get(20,TimeUnit.SECONDS).authorId()).isEqualTo(f.owner);
   }
   assertThat(f.itemCount(f.owner)).isEqualTo(30);assertThat(f.itemCount(f.other)).isOne();
  }
 }
 @Test void missingProjectedMediaRollsBackBothOwnedRowsAndBudget(){
  try(var f=new Fixture()){
   f.seed(f.owner,29);f.omitMedia=true;
   assertThatThrownBy(()->f.publish(f.owner,Audience.PUBLIC)).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
   assertThat(f.itemCount(f.owner)).isEqualTo(29);assertThat(f.postCount(f.owner)).isEqualTo(29);
   f.omitMedia=false;assertThat(f.publish(f.owner,Audience.PUBLIC).media()).isNotNull();
   assertThat(f.itemCount(f.owner)).isEqualTo(30);assertThat(f.postCount(f.owner)).isEqualTo(30);
  }
 }
 static final class Held {
  final AtomicBoolean first=new AtomicBoolean(true);final CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);
  void hold(){if(!first.compareAndSet(true,false))return;entered.countDown();try{if(!release.await(15,TimeUnit.SECONDS))throw new AssertionError("fixture release timeout");}catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}}
 }
 record Result(ShortVideoView receipt,Throwable failure){}
 static Result capture(java.util.function.Supplier<ShortVideoView> s){try{return new Result(s.get(),null);}catch(Throwable t){return new Result(null,t);}}
 static NexoraPrincipal principal(UUID id){return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");}
 static final class Fixture implements AutoCloseable {
  final UUID owner=UUID.randomUUID(),other=UUID.randomUUID();final JdbcTemplate jdbc;final EntityManagerFactory emf;final EntityManager em;final TransactionTemplate tx;
  final ShortVideoRepository raw,items;final ShortVideoService service;final Map<UUID,UUID> mediaByPost=new ConcurrentHashMap<>();
  volatile Audience ceiling=null;volatile boolean omitMedia;
  Fixture(){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);var cfg=new Configuration().addAnnotatedClass(ShortVideoEntity.class).addAnnotatedClass(PostEntity.class).addAnnotatedClass(com.nexora.posts.domain.PostEntityRef.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   em=SharedEntityManagerCreator.createSharedEntityManager(emf);var factory=new JpaRepositoryFactory(em);raw=factory.getRepository(ShortVideoRepository.class);items=mock(ShortVideoRepository.class,delegatesTo(raw));
   // The established companion PostComposition boundary is represented by a synthetic owned row and
   // authoritative allowed projection. This isolates the actual ShortVideo service, repository and projector.
   var posts=mock(PostComposition.class);
   when(posts.publishCompanion(any(),any())).thenAnswer(c->{NexoraPrincipal who=c.getArgument(0);PostComposition.CompanionPost command=c.getArgument(1);return createPost(who.userId(),command.mediaAssetId(),command.caption(),ceiling==null?command.audience():ceiling);});
   var hydration=mock(PostFeedHydration.class);
   when(hydration.hydrate(any(),any())).thenAnswer(c->{List<UUID> ids=c.getArgument(1);var out=new ArrayList<PostView>();for(UUID id:ids){var row=em.find(PostEntity.class,id);if(row==null)continue;var p=mock(PostView.class);when(p.id()).thenReturn(id);when(p.authorHandle()).thenReturn("fixture");when(p.authorDisplayName()).thenReturn("Fixture");when(p.audience()).thenReturn(row.getAudience().name());when(p.body()).thenReturn(row.getBody());when(p.entities()).thenReturn(List.of());when(p.media()).thenReturn(omitMedia?List.of():List.of(new MediaView(mediaByPost.get(id),"VIDEO","READY","video/mp4",360,640,1000,null,null,List.of(),null)));out.add(p);}return out;});
   var profiles=mock(ProfileSummaries.class);when(profiles.summariesOf(any(),any())).thenReturn(Map.of());var graph=mock(SocialGraph.class);when(graph.relationships(any(),any())).thenReturn(Map.of());
   var progress=mock(WatchProgressRepository.class);when(progress.findForViewer(any(),any())).thenReturn(List.of());var projector=new ShortVideoProjector(hydration,profiles,graph,mock(MediaAccess.class),progress);var props=PropertiesFixture.defaults();var clock=Clock.fixed(NOW,ZoneOffset.UTC);
   service=new ShortVideoService(items,mock(WatchEventRepository.class),progress,mock(ShortVideoVisibility.class),projector,posts,graph,mock(RateLimiter.class),mock(DomainEventPublisher.class),new SignedCursor(props,clock),props,clock);
  }
  UUID createPost(UUID author,UUID media,String caption,Audience audience){UUID id=UUID.randomUUID();em.persist(PostEntity.publish(id,author,PostEntity.Kind.SHORT_VIDEO,caption,audience,PostEntity.ReplySettings.EVERYONE,true,"en",null,NOW));mediaByPost.put(id,media);return id;}
  void seed(UUID who,int n){tx.executeWithoutResult(t->{for(int i=0;i<n;i++){UUID asset=UUID.randomUUID();UUID post=createPost(who,asset,"Fixture",Audience.PUBLIC);var item=ShortVideoEntity.publish(UUID.randomUUID(),who,asset,null,"Fixture",1000,Audience.PUBLIC,NOW.minusSeconds(1));item.attachPost(post);em.persist(item);}});}
  ShortVideoView publish(UUID who,Audience audience){return tx.execute(t->service.publish(principal(who),new ShortVideoService.PublishCommand(UUID.randomUUID(),null,"Synthetic caption",1000,audience,"en")));}
  long itemCount(UUID who){return jdbc.queryForObject("SELECT count(*) FROM shortvideo_item WHERE author_id=?",Long.class,who);}
  long postCount(UUID who){return jdbc.queryForObject("SELECT count(*) FROM posts_post WHERE author_id=?",Long.class,who);}
  Audience companionAudience(UUID id){return Audience.valueOf(jdbc.queryForObject("SELECT audience FROM posts_post WHERE id=?",String.class,id));}
  Audience itemAudience(UUID id){return Audience.valueOf(jdbc.queryForObject("SELECT audience FROM shortvideo_item WHERE id=?",String.class,id));}
  Held holdCount(UUID who){var held=new Held();doAnswer(c->{long n=raw.countByAuthorSince(who,c.getArgument(1));held.hold();return n;}).when(items).countByAuthorSince(eq(who),any());return held;}
  void waitLock(int pid)throws Exception{long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);while(System.nanoTime()<deadline){if(jdbc.queryForList("SELECT wait_event_type FROM pg_stat_activity WHERE pid=?",String.class,pid).contains("Lock"))return;Thread.sleep(20);}throw new AssertionError("expected actual PostgreSQL owner publication lock wait");}
  public void close(){emf.close();jdbc.update("DELETE FROM shortvideo_item WHERE author_id IN (?,?)",owner,other);jdbc.update("DELETE FROM posts_post WHERE author_id IN (?,?)",owner,other);}
 }
}
