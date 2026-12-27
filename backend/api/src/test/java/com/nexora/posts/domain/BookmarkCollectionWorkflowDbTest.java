package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.BookmarkRepository;
import com.nexora.posts.infrastructure.PostRepository;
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
import java.util.concurrent.atomic.AtomicInteger;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class BookmarkCollectionWorkflowDbTest {
 static final Instant NOW=Instant.parse("2026-12-27T15:00:00Z");
 @Test void normalNamedCollectionMustHaveIndependentPagingFromDefaultCollection(){
  try(var f=new Fixture()){
   f.seed(null,2);f.seed("@default",2);
   var page=f.list("",1,null);assertThat(page.items()).hasSize(1);assertThat(page.nextCursor()).isNotNull();
   assertThat(f.list("",1,page.nextCursor()).items()).hasSize(1);
   assertThatThrownBy(()->f.list("@default",1,page.nextCursor())).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
  }
 }
 @Test void ordinaryNamedCollectionMustHaveIndependentPagingFromAllCollections(){
  try(var f=new Fixture()){
   f.seed("-",2);f.seed("Reading",2);
   var page=f.list(null,1,null);assertThat(page.nextCursor()).isNotNull();
   assertThatThrownBy(()->f.list("-",1,page.nextCursor())).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
  }
 }
 @Test void normalDifferentNamedCollectionsAlreadyRejectDifferentCursorAndContinueOwn(){
  try(var f=new Fixture()){
   f.seed("Reading",3);f.seed("Later",3);
   var first=f.list("Reading",2,null);assertThat(first.items()).hasSize(2);assertThat(first.nextCursor()).isNotNull();
   var second=f.list("Reading",2,first.nextCursor());assertThat(second.items()).hasSize(1);assertThat(second.nextCursor()).isNull();
   assertThatThrownBy(()->f.list("Later",2,first.nextCursor())).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
  }
 }
 @Test void ordinaryConcurrentRenameAndPreserveSaveKeepRenamedReceipt() throws Exception {
  try(var f=new Fixture()){
   UUID post=f.seed("Reading",1).getFirst();var held=new CountDownLatch(1);var release=new CountDownLatch(1);var started=new CountDownLatch(1);var pid=new AtomicInteger();
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(()->f.tx.execute(t->{int n=f.service.renameCollection(f.actor,"Reading","Later");held.countDown();await(release);return n;}));
    assertThat(held.await(10,TimeUnit.SECONDS)).isTrue();
    var b=pool.submit(()->f.tx.execute(t->{pid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));started.countDown();return f.service.save(f.actor,post,null,true);}));
    try{assertThat(started.await(10,TimeUnit.SECONDS)).isTrue();f.waitLock(pid.get());}finally{release.countDown();}
    assertThat(a.get(15,TimeUnit.SECONDS)).isOne();assertThat(b.get(15,TimeUnit.SECONDS).collection()).isEqualTo("Later");
   }
   assertThat(f.collection(post)).isEqualTo("Later");assertThat(f.count()).isOne();
  }
 }
 @Test void ordinaryConcurrentDifferentCollectionSavesAtCapSerialize() throws Exception {
  try(var f=new Fixture()){
   for(int i=1;i<=49;i++)f.seed("Collection "+i,1);
   UUID aPost=f.post(),bPost=f.post();var held=new CountDownLatch(1);var release=new CountDownLatch(1);var started=new CountDownLatch(1);var pid=new AtomicInteger();
   try(var pool=Executors.newFixedThreadPool(2)){
    var a=pool.submit(()->f.tx.execute(t->{var row=f.service.save(f.actor,aPost,"Collection 50",false);held.countDown();await(release);return row;}));
    assertThat(held.await(10,TimeUnit.SECONDS)).isTrue();
    var b=pool.submit(()->f.tx.execute(t->{pid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));started.countDown();return f.service.save(f.actor,bPost,"Another collection",false);}));
    try{assertThat(started.await(10,TimeUnit.SECONDS)).isTrue();f.waitLock(pid.get());}finally{release.countDown();}
    assertThat(a.get(15,TimeUnit.SECONDS).created()).isTrue();assertThatThrownBy(()->b.get(15,TimeUnit.SECONDS)).hasCauseInstanceOf(NexoraException.class);
   }
   assertThat(f.count()).isEqualTo(50);assertThat(f.collection(aPost)).isEqualTo("Collection 50");
  }
 }
 @Test void formerScopeCursorUsesExplicitStandardReloadInsteadOfContinuing(){
  try(var f=new Fixture()){
   var post=f.seed("Reading",2).getFirst();
   // A synthetic outstanding cursor issued by the previous compatible source version.
   String old=f.cursors.encode(Cursor.ofInstant(NOW.minusSeconds(1),post,f.owner,"posts.bookmarks",
       SignedCursor.filterHash("posts.bookmarks","Reading"),NOW));
   assertThatThrownBy(()->f.list("Reading",1,old)).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
   assertThat(f.list("Reading",1,null).items()).hasSize(1);
  }
 }
 @Test void sameCanonicalNamedSelectionContinuesWithTrimmedLabel(){
  try(var f=new Fixture()){
   f.seed("Reading",3);var first=f.list(" Reading ",1,null);
   assertThat(first.nextCursor()).isNotNull();var next=f.list("Reading",2,first.nextCursor());
   assertThat(next.items()).hasSize(2);assertThat(next.nextCursor()).isNull();
  }
 }
 @Test void defaultAndAllOwnPagingRemainIndependentAndUsable(){
  try(var f=new Fixture()){
   f.seed(null,3);f.seed("Reading",2);
   var first=f.list("",2,null);assertThat(first.items()).hasSize(2);assertThat(first.nextCursor()).isNotNull();
   var second=f.list(" ",2,first.nextCursor());assertThat(second.items()).hasSize(1);assertThat(second.nextCursor()).isNull();
   var all=f.list(null,4,null);assertThat(all.items()).hasSize(4);assertThat(all.nextCursor()).isNotNull();
   assertThat(f.list(null,4,all.nextCursor()).items()).hasSize(1);
  }
 }
 @Test void ordinaryNamedBookmarksWithinOneMillisecondContinueExactly(){
  try(var f=new Fixture()){var ids=f.seed("Reading",4);preciseTimes(f,ids);checkContinuity(f,"Reading",ids);}
 }
 @Test void ordinaryDefaultBookmarksWithinOneMillisecondContinueExactly(){
  try(var f=new Fixture()){var ids=f.seed(null,4);preciseTimes(f,ids);checkContinuity(f,"",ids);}
 }
 @Test void ordinaryAllBookmarksWithinOneMillisecondContinueExactly(){
  try(var f=new Fixture()){var ids=f.seed("Reading",4);preciseTimes(f,ids);checkContinuity(f,null,ids);}
 }
 @Test void exactMicrosecondTiesKeepDatabaseIdOrderAcrossPages(){
  try(var f=new Fixture()){
   var ids=f.seed("Reading",4);for(UUID id:ids)f.at(id,NOW.minusSeconds(1).plusNanos(123_000));
   var ordered=f.jdbc.queryForList("SELECT post_id FROM posts_bookmark WHERE user_id=? ORDER BY created_at DESC,post_id DESC",UUID.class,f.owner);
   checkContinuity(f,"Reading",ordered);
  }
 }
 @Test void formerV2ScopeOutstandingCursorUsesStandardReload(){
  try(var f=new Fixture()){
   UUID id=f.seed("Reading",2).getFirst();
   String old=f.cursors.encode(Cursor.ofInstant(NOW.minusSeconds(1),id,f.owner,"posts.bookmarks",
       SignedCursor.filterHash("posts.bookmarks","v2","NAMED","Reading"),NOW));
   assertThatThrownBy(()->f.list("Reading",1,old)).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
   assertThat(f.list("Reading",1,null).items()).hasSize(1);
  }
 }
 private static void preciseTimes(Fixture f,List<UUID> ids){
  for(int i=0;i<ids.size();i++)f.at(ids.get(i),NOW.minusSeconds(1).plusNanos((9-i*2)*100_000L));
 }
 private static void checkContinuity(Fixture f,String collection,List<UUID> ids){
  String cursor=null;
  for(UUID id:ids){var page=f.list(collection,1,cursor);assertThat(page.items()).extracting(PostView::id).containsExactly(id);cursor=page.nextCursor();}
  assertThat(cursor).isNull();
 }
 static void await(CountDownLatch l){try{if(!l.await(15,TimeUnit.SECONDS))throw new AssertionError("fixture release timeout");}catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}}
 static final class Fixture implements AutoCloseable {
  final UUID owner=UUID.randomUUID();final NexoraPrincipal actor=new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
  final JdbcTemplate jdbc;final TransactionTemplate tx;final EntityManagerFactory emf;final BookmarkRepository repo;final BookmarkService service;final SignedCursor cursors;
  Fixture(){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);var cfg=new Configuration().addAnnotatedClass(BookmarkEntity.class).addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));repo=factory.getRepository(BookmarkRepository.class);var users=factory.getRepository(UserRepository.class);
   var accounts=mock(AccountDirectory.class);when(accounts.lockStateForSecurityChange(any(UUID.class))).thenAnswer(c->users.lockStateForSecurityChange(c.getArgument(0)).map(NexoraPrincipal.AccountState::valueOf));
   var posts=mock(PostRepository.class);when(posts.findLive(any())).thenReturn(Optional.of(mock(PostEntity.class)));
   var hydration=mock(PostFeedHydration.class);when(hydration.hydrate(any(),any())).thenAnswer(c->{List<UUID> ids=c.getArgument(1);return ids.stream().map(id->{var row=mock(PostView.class);when(row.id()).thenReturn(id);when(row.viewerBookmarked()).thenReturn(true);return row;}).toList();});
   var props=PropertiesFixture.defaults();var clock=Clock.fixed(NOW,ZoneOffset.UTC);cursors=new SignedCursor(props,clock);service=new BookmarkService(repo,accounts,posts,mock(PostVisibility.class),hydration,cursors,props,clock);
   String handle="bookmark"+owner.toString().replace("-","").substring(0,12);jdbc.update("INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region) VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW')",owner,handle,handle,"Fixture");
  }
  UUID post(){UUID id=UUID.randomUUID();jdbc.update("INSERT INTO posts_post(id,author_id,kind,body,audience,state) VALUES (?,?,'TEXT','Synthetic fixture','PUBLIC','PUBLISHED')",id,owner);return id;}
  List<UUID> seed(String name,int n){var ids=new ArrayList<UUID>();for(int i=0;i<n;i++){UUID id=post();jdbc.update("INSERT INTO posts_bookmark(user_id,post_id,collection,created_at) VALUES (?,?,?,?)",owner,id,name,NOW.minusSeconds(i+1L).atOffset(ZoneOffset.UTC));ids.add(id);}return ids;}
  void at(UUID id,Instant time){jdbc.update("UPDATE posts_bookmark SET created_at=? WHERE user_id=? AND post_id=?",time.atOffset(ZoneOffset.UTC),owner,id);}
  Page<PostView> list(String filter,int limit,String cursor){return tx.execute(t->service.list(actor,filter,limit,cursor));}
  int count(){return jdbc.queryForObject("SELECT count(*) FROM posts_bookmark WHERE user_id=?",Integer.class,owner);}
  String collection(UUID post){return jdbc.queryForObject("SELECT collection FROM posts_bookmark WHERE user_id=? AND post_id=?",String.class,owner,post);}
  void waitLock(int pid)throws Exception{long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);while(System.nanoTime()<deadline){if(jdbc.queryForList("SELECT wait_event_type FROM pg_stat_activity WHERE pid=?",String.class,pid).contains("Lock"))return;Thread.sleep(20);}throw new AssertionError("expected actual PostgreSQL account lock wait");}
  public void close(){jdbc.update("DELETE FROM posts_bookmark WHERE user_id=?",owner);jdbc.update("DELETE FROM posts_post WHERE author_id=?",owner);jdbc.update("DELETE FROM identity_user WHERE id=?",owner);emf.close();}
 }
}
