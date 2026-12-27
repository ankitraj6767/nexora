package com.nexora.stories.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.stories.api.StoryKind;
import com.nexora.stories.api.StoryViewerView;
import com.nexora.stories.infrastructure.*;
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
import java.util.function.IntPredicate;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class StoryViewerContinuationDbTest {
 static final Instant NOW=Instant.parse("2026-12-27T15:00:00Z");
 @Test void ordinaryMissingSummaryDoesNotConsumeVisiblePageSlot(){
  try(var f=new Fixture()){
   List<UUID> ids=f.seed(5,i->i==1||i==3||i==4,false);
   var first=f.page(2,null);
   assertThat(first.items()).extracting(StoryViewerView::userId).containsExactly(ids.get(1),ids.get(3));
   assertThat(first.nextCursor()).isNotNull();assertThat(first.totalCount()).isNull();
   var second=f.page(2,first.nextCursor());
   assertThat(second.items()).extracting(StoryViewerView::userId).containsExactly(ids.get(4));
   assertThat(second.nextCursor()).isNull();assertThat(second.totalCount()).isNull();
  }
 }
 @Test void ordinaryExactVisiblePageAndOnlyMissingTailIsExhausted(){
  try(var f=new Fixture()){
   var ids=f.seed(120,i->i==0||i==1,false);var page=f.page(2,null);
   assertThat(page.items()).extracting(StoryViewerView::userId).containsExactly(ids.get(0),ids.get(1));
   assertThat(page.nextCursor()).isNull();
  }
 }
 @Test void exhaustedMissingSummariesReturnGenuineEmpty(){
  try(var f=new Fixture()){
   f.seed(500,i->false,false);var page=f.page(10,null);
   assertThat(page.items()).isEmpty();assertThat(page.nextCursor()).isNull();assertThat(page.totalCount()).isNull();
  }
 }
 @Test void boundedUnresolvedSourceReportsUnavailableInsteadOfInventingContinuation(){
  try(var f=new Fixture()){
   f.seed(501,i->i==500,false);
   assertThatThrownBy(()->f.page(10,null)).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
  }
 }
 @Test void boundedShortVisiblePageContinuesWithoutSkippingOlderResolvedViewer(){
  try(var f=new Fixture()){
   var ids=f.seed(501,i->i==498||i==500,false);
   var first=f.page(10,null);
   assertThat(first.items()).extracting(StoryViewerView::userId).containsExactly(ids.get(498));
   assertThat(first.nextCursor()).isNotNull();
   var second=f.page(10,first.nextCursor());
   assertThat(second.items()).extracting(StoryViewerView::userId).containsExactly(ids.get(500));
   assertThat(second.nextCursor()).isNull();
  }
 }
 @Test void ordinaryEqualTimeTiesAndPageCapRemainStable(){
  try(var f=new Fixture()){
   var ids=f.seed(105,i->true,true);
   var expected=ids.reversed();
   var first=f.page(100,null);
   assertThat(first.items()).extracting(StoryViewerView::userId).containsExactlyElementsOf(expected.subList(0,100));
   assertThat(first.nextCursor()).isNotNull();
   var second=f.page(100,first.nextCursor());
   assertThat(second.items()).extracting(StoryViewerView::userId).containsExactlyElementsOf(expected.subList(100,105));
   assertThat(second.nextCursor()).isNull();
  }
 }
 @Test void ordinaryWatchTimesWithinOneMillisecondContinueWithoutSkipping(){
  try(var f=new Fixture()){
   var ids=f.seed(4,i->true,false);
   for(int i=0;i<ids.size();i++)f.at(ids.get(i),NOW.minusSeconds(1).plusNanos((9-i*2)*100_000L));
   String cursor=null;
   for(UUID expected:ids){
    var page=f.page(1,cursor);
    assertThat(page.items()).extracting(StoryViewerView::userId).containsExactly(expected);
    cursor=page.nextCursor();
   }
   assertThat(cursor).isNull();
  }
 }
 @Test void exactMicrosecondTiesContinueInExistingUuidOrder(){
  try(var f=new Fixture()){
   var ids=f.seed(3,i->true,false);for(UUID id:ids)f.at(id,NOW.minusSeconds(1).plusNanos(123_000));
   var first=f.page(1,null);assertThat(first.items()).extracting(StoryViewerView::userId).containsExactly(ids.get(2));
   var second=f.page(1,first.nextCursor());assertThat(second.items()).extracting(StoryViewerView::userId).containsExactly(ids.get(1));
   var third=f.page(1,second.nextCursor());assertThat(third.items()).extracting(StoryViewerView::userId).containsExactly(ids.get(0));
   assertThat(third.nextCursor()).isNull();
  }
 }
 static final class Fixture implements AutoCloseable {
  final UUID owner=UUID.randomUUID(),story=UUID.randomUUID();final NexoraPrincipal actor=new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");
  final JdbcTemplate jdbc;final EntityManagerFactory emf;final TransactionTemplate tx;final StoryService service;
  final Set<UUID> summaries=new HashSet<>();
  Fixture(){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);var cfg=new Configuration().addAnnotatedClass(StoryEntity.class).addAnnotatedClass(StoryViewEntity.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   var em=SharedEntityManagerCreator.createSharedEntityManager(emf);var factory=new JpaRepositoryFactory(em);var stories=factory.getRepository(StoryRepository.class);var views=factory.getRepository(StoryViewRepository.class);
   var accounts=mock(AccountDirectory.class);
   when(accounts.findAllById(any())).thenAnswer(c->{Collection<UUID> ids=c.getArgument(0);return ids.stream().filter(summaries::contains)
       .map(id->new AccountDirectory.Account(id,"fixture","Fixture",NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.AgeBand.ADULT_18_PLUS,"en","UTC","ROW",null,false,false)).toList();});
   var graph=mock(SocialGraph.class);when(graph.blockedAmong(eq(owner),any())).thenReturn(Set.of());
   var profiles=mock(ProfileSummaries.class);when(profiles.summariesOf(any(),any())).thenReturn(Map.of());
   var media=mock(MediaAccess.class);var stickers=mock(StoryStickerRepository.class);var props=PropertiesFixture.defaults();var clock=Clock.fixed(NOW,ZoneOffset.UTC);
   var limits=mock(EffectiveLimits.class);when(limits.current()).thenReturn(props.limits());
   var projector=new StoryProjector(stickers,views,media,accounts,profiles,mock(ViewerReactions.class),mock(StoryPollVoteRepository.class),new ObjectMapper(),clock);
   service=new StoryService(stories,views,stickers,mock(StoryVisibility.class),projector,media,graph,mock(PrivacyDecisionService.class),accounts,mock(RateLimiter.class),mock(DomainEventPublisher.class),new SignedCursor(props,clock),props,limits,new ObjectMapper(),clock);
   tx.executeWithoutResult(t->em.persist(StoryEntity.create(story,owner,StoryKind.TEXT,null,"Fixture",null,Audience.FRIENDS,Duration.ofHours(1),NOW.minusSeconds(1))));
  }
  List<UUID> seed(int n,IntPredicate resolved,boolean tied){
   var ids=new ArrayList<UUID>();var rows=new ArrayList<Object[]>();
   for(int i=0;i<n;i++){
    UUID id=new UUID(0,i+1L);ids.add(id);if(resolved.test(i))summaries.add(id);
    var at=tied?NOW.minusSeconds(1):NOW.minusSeconds(i+1L);rows.add(new Object[]{story,id,true,at.atOffset(ZoneOffset.UTC)});
   }
   jdbc.batchUpdate("INSERT INTO stories_view(story_id,viewer_id,completed,viewed_at) VALUES (?,?,?,?)",rows);return ids;
  }
  void at(UUID id,Instant time){jdbc.update("UPDATE stories_view SET viewed_at=? WHERE story_id=? AND viewer_id=?",time.atOffset(ZoneOffset.UTC),story,id);}
  Page<StoryViewerView> page(int limit,String cursor){return tx.execute(t->service.viewers(actor,story,limit,cursor));}
  public void close(){emf.close();jdbc.update("DELETE FROM stories_story WHERE id=? AND author_id=?",story,owner);}
 }
}
