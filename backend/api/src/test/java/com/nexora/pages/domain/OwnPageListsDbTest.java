package com.nexora.pages.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.CurrentRoleAuthority;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageState;
import com.nexora.pages.api.PageView;
import com.nexora.pages.infrastructure.*;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.api.ProfileSummaries;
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
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class OwnPageListsDbTest {
 static final Instant NOW=Instant.parse("2026-12-27T15:00:00Z");
 @Test void ordinaryManagedRolesBeyondFiftyHaveContinuation(){
  try(var f=new Fixture()){
   f.seed(55,true,false,true);
   var first=f.mine(50,null);assertThat(first.items()).hasSize(50);
   assertThat(first.items()).allSatisfy(p->assertThat(p.viewerRole()).isNotNull());
   assertThat(first.nextCursor()).isNotNull();
   var second=f.mine(50,first.nextCursor());assertThat(second.items()).hasSize(5);assertThat(second.nextCursor()).isNull();
   var actual=new ArrayList<UUID>();first.items().forEach(p->actual.add(p.id()));second.items().forEach(p->actual.add(p.id()));
   assertThat(actual).containsExactlyElementsOf(f.order(true));assertThat(first.totalCount()).isNull();assertThat(second.totalCount()).isNull();
  }
 }
 @Test void ordinaryFollowedPagesBeyondFiftyHaveContinuation(){
  try(var f=new Fixture()){
   f.seed(55,false,true,true);
   var first=f.following(50,null);assertThat(first.items()).hasSize(50);assertThat(first.items()).allSatisfy(p->assertThat(p.viewerFollows()).isTrue());
   assertThat(first.nextCursor()).isNotNull();
   var second=f.following(50,first.nextCursor());assertThat(second.items()).hasSize(5);assertThat(second.nextCursor()).isNull();
   var actual=new ArrayList<UUID>();first.items().forEach(p->actual.add(p.id()));second.items().forEach(p->actual.add(p.id()));
   assertThat(actual).containsExactlyElementsOf(f.order(false));assertThat(first.totalCount()).isNull();assertThat(second.totalCount()).isNull();
  }
 }
 @Test void currentManagedRoleOrderUsesMembershipTimeAndTieOrder(){
  try(var f=new Fixture()){
   f.seed(8,true,false,true);
   var expected=f.order(true);
   var page=f.mine(50,null);assertThat(page.items()).extracting(PageView::id).containsExactlyElementsOf(expected);
   assertThat(page.nextCursor()).isNull();
  }
 }
 @Test void currentFollowedOrderUsesMembershipTimeAndTieOrder(){
  try(var f=new Fixture()){
   f.seed(8,false,true,true);
   var expected=f.order(false);
   var page=f.following(50,null);assertThat(page.items()).extracting(PageView::id).containsExactlyElementsOf(expected);
   assertThat(page.nextCursor()).isNull();
  }
 }
 @Test void ordinaryDraftManagedAndUnpublishedFollowProjectionControls(){
  try(var f=new Fixture()){
   UUID draft=f.add(true,false,PageState.DRAFT,NOW.minusSeconds(1));
   UUID publicFollow=f.add(false,true,PageState.PUBLISHED,NOW.minusSeconds(2));
   UUID removedFromPublic=f.add(false,true,PageState.UNPUBLISHED,NOW.minusSeconds(3));
   assertThat(f.mine(50,null).items()).extracting(PageView::id).containsExactly(draft);
   assertThat(f.following(50,null).items()).extracting(PageView::id).containsExactly(publicFollow).doesNotContain(removedFromPublic);
   assertThat(f.following(50,null).nextCursor()).isNull();
  }
 }
 @Test void exactSubmillisecondMembershipContinuationOnBothOwnLists(){
  try(var f=new Fixture()){
   for(int i=0;i<4;i++)f.add(true,true,PageState.PUBLISHED,NOW.minusSeconds(1).plusNanos((9-i*2)*100_000L));
   var expected=f.order(true);String mine=null,following=null;
   for(UUID id:expected){
    var a=f.mine(1,mine);var b=f.following(1,following);
    assertThat(a.items()).extracting(PageView::id).containsExactly(id);
    assertThat(b.items()).extracting(PageView::id).containsExactly(id);
    mine=a.nextCursor();following=b.nextCursor();
   }
   assertThat(mine).isNull();assertThat(following).isNull();
  }
 }
 @Test void ordinaryCurrentRoleChangesBeforeNextPageAreRechecked(){
  try(var f=new Fixture()){
   UUID first=f.add(true,false,PageState.PUBLISHED,NOW);UUID removed=f.add(true,false,PageState.PUBLISHED,NOW.minusSeconds(1));UUID older=f.add(true,false,PageState.DRAFT,NOW.minusSeconds(2));
   var head=f.mine(1,null);assertThat(head.items()).extracting(PageView::id).containsExactly(first);
   f.jdbc.update("DELETE FROM pages_role WHERE user_id=? AND page_id=?",f.actorId,removed);
   var tail=f.mine(2,head.nextCursor());assertThat(tail.items()).extracting(PageView::id).containsExactly(older);
   assertThat(tail.nextCursor()).isNull();assertThat(tail.items().getFirst().viewerRole()).isNotNull();
  }
 }
 @Test void ordinaryOwnFollowingChangesBeforeNextPageAreRechecked(){
  try(var f=new Fixture()){
   UUID first=f.add(false,true,PageState.PUBLISHED,NOW);UUID unfollowed=f.add(false,true,PageState.PUBLISHED,NOW.minusSeconds(1));UUID older=f.add(false,true,PageState.PUBLISHED,NOW.minusSeconds(2));
   var head=f.following(1,null);assertThat(head.items()).extracting(PageView::id).containsExactly(first);
   f.jdbc.update("DELETE FROM pages_follower WHERE user_id=? AND page_id=?",f.actorId,unfollowed);
   var tail=f.following(2,head.nextCursor());assertThat(tail.items()).extracting(PageView::id).containsExactly(older);
   assertThat(tail.nextCursor()).isNull();assertThat(tail.items().getFirst().viewerFollows()).isTrue();
  }
 }
 @Test void boundedUnavailableFollowRowsDoNotInventAnEndOfList(){
  try(var f=new Fixture()){
   f.bulkFollowing(501,i->i==500);
   assertThatThrownBy(()->f.following(10,null)).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
  }
 }
 @Test void shortVisibleFollowContinuationPreservesLaterCurrentPublishedPage(){
  try(var f=new Fixture()){
   var ids=f.bulkFollowing(501,i->i==498||i==500);
   var first=f.following(10,null);assertThat(first.items()).extracting(PageView::id).containsExactly(ids.get(498));assertThat(first.nextCursor()).isNotNull();
   var second=f.following(10,first.nextCursor());assertThat(second.items()).extracting(PageView::id).containsExactly(ids.get(500));assertThat(second.nextCursor()).isNull();
  }
 }
 @Test void ordinaryExhaustedUnavailableFollowRowsReturnGenuineEmpty(){
  try(var f=new Fixture()){
   f.bulkFollowing(500,i->false);
   var page=f.following(10,null);assertThat(page.items()).isEmpty();assertThat(page.nextCursor()).isNull();assertThat(page.totalCount()).isNull();
  }
 }
 @Test void ownManagedAndFollowingCursorsKeepTheirSeparateListScopes(){
  try(var f=new Fixture()){
   f.seed(3,true,true,false);var head=f.mine(1,null);assertThat(head.nextCursor()).isNotNull();
   assertThatThrownBy(()->f.following(1,head.nextCursor())).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
  }
 }
 static final class Fixture implements AutoCloseable{
  final UUID actorId=UUID.randomUUID();final NexoraPrincipal actor=new NexoraPrincipal(actorId,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");
  final JdbcTemplate jdbc;final EntityManagerFactory emf;final EntityManager em;final TransactionTemplate tx;final PageService service;
  final List<UUID> ids=new ArrayList<>();
  Fixture(){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);var cfg=new Configuration().addAnnotatedClass(PageEntity.class).addAnnotatedClass(PageRoleEntity.class).addAnnotatedClass(PageFollowerEntity.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   em=SharedEntityManagerCreator.createSharedEntityManager(emf);var factory=new JpaRepositoryFactory(em);var pages=factory.getRepository(PageRepository.class);var roles=factory.getRepository(PageRoleRepository.class);var followers=factory.getRepository(PageFollowerRepository.class);
   var profiles=mock(ProfileSummaries.class);var projector=new PageProjector(roles,followers,profiles);var props=PropertiesFixture.defaults();var clock=Clock.fixed(NOW,ZoneOffset.UTC);
   service=new PageService(pages,roles,followers,mock(VerificationRequestRepository.class),mock(PageAuthority.class),projector,mock(RateLimiter.class),mock(DomainEventPublisher.class),new SignedCursor(props,clock),props,new ObjectMapper(),clock,mock(CurrentRoleAuthority.class));
  }
  UUID add(boolean managed,boolean followed,PageState state,Instant edgeAt){
   UUID id=UUID.randomUUID(),owner=UUID.randomUUID();ids.add(id);String slug="fixture-"+id.toString().replace("-","");
   tx.executeWithoutResult(t->{var p=PageEntity.create(id,slug,"Fixture","Community",null,owner,NOW.minusSeconds(50));p.transitionTo(state);em.persist(p);em.flush();if(managed)em.persist(PageRoleEntity.of(id,actorId,PageRole.ANALYST,owner,edgeAt));if(followed)em.persist(PageFollowerEntity.of(id,actorId,edgeAt));});return id;
  }
  void seed(int n,boolean managed,boolean followed,boolean ties){for(int i=0;i<n;i++)add(managed,followed,followed?PageState.PUBLISHED:(i%2==0?PageState.DRAFT:PageState.PUBLISHED),NOW.minusSeconds(ties?i/2:i));}
  List<UUID> order(boolean managed){return jdbc.queryForList(managed?"SELECT page_id FROM pages_role WHERE user_id=? ORDER BY created_at DESC,page_id DESC":"SELECT page_id FROM pages_follower WHERE user_id=? ORDER BY created_at DESC,page_id DESC",UUID.class,actorId);}
  Page<PageView> mine(int limit,String cursor){return tx.execute(t->service.mine(actor,limit,cursor));}
  Page<PageView> following(int limit,String cursor){return tx.execute(t->service.following(actor,limit,cursor));}
  List<UUID> bulkFollowing(int n,java.util.function.IntPredicate visible){
   var pageRows=new ArrayList<Object[]>();var edgeRows=new ArrayList<Object[]>();var result=new ArrayList<UUID>();
   for(int i=0;i<n;i++){UUID id=UUID.randomUUID();ids.add(id);result.add(id);String slug="fixture-"+id.toString().replace("-","");
    pageRows.add(new Object[]{id,slug,"Fixture","Community",UUID.randomUUID(),visible.test(i)?"PUBLISHED":"UNPUBLISHED",NOW.minusSeconds(1000).atOffset(ZoneOffset.UTC)});
    edgeRows.add(new Object[]{id,actorId,NOW.minusSeconds(i).atOffset(ZoneOffset.UTC)});
   }
   jdbc.batchUpdate("INSERT INTO pages_page(id,slug,name,category,owner_user_id,state,created_at) VALUES (?,?,?,?,?,?,?)",pageRows);
   jdbc.batchUpdate("INSERT INTO pages_follower(page_id,user_id,created_at) VALUES (?,?,?)",edgeRows);
   return result;
  }
  public void close(){emf.close();for(UUID id:ids)jdbc.update("DELETE FROM pages_page WHERE id=?",id);}
 }
}
