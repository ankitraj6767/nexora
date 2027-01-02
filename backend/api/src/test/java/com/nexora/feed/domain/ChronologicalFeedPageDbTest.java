package com.nexora.feed.domain;

import com.nexora.feed.api.FeedKind;
import com.nexora.feed.api.ChronologicalFeedPage;
import com.nexora.feed.web.ChronologicalFeedPageController;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.feed.infrastructure.*;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.posts.api.MutedKeywordFilter;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.posts.api.PostView;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Ordinary all-public chronological timeline pagination with actual disposable PostgreSQL ordering. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ChronologicalFeedPageDbTest {
    private static final Instant NOW=Instant.parse("2027-01-02T08:00:00.123456Z");

    @Test void followingConsumesBothEqualTimestampPosts(){
        try(var f=new Fixture()){
            f.seed();
            assertThat(f.drain(ChronologicalFeedPage.Kind.FOLLOWING,1)).containsExactlyElementsOf(f.expected());
        }
    }

    @Test void friendsConsumesBothEqualTimestampPosts(){
        try(var f=new Fixture()){
            f.seed();
            assertThat(f.drain(ChronologicalFeedPage.Kind.FRIENDS,1)).containsExactlyElementsOf(f.expected());
        }
    }

    @Test void untiedChronologicalPagesRemainOrdered(){
        try(var f=new Fixture()){
            f.add(NOW.minusSeconds(2));f.add(NOW.minusSeconds(1));f.add(NOW);
            assertThat(f.legacyDrain(FeedKind.FOLLOWING)).containsExactlyElementsOf(f.expected());
        }
    }

    @Test void legacyTimestampRouteRemainsUnchanged(){
        try(var f=new Fixture()){
            f.seed();
            var expected=f.expected();
            assertThat(f.legacyDrain(FeedKind.FOLLOWING)).containsExactly(expected.getFirst(),expected.getLast());
            assertThat(f.legacyDrain(FeedKind.FRIENDS)).containsExactly(expected.getFirst(),expected.getLast());
        }
    }

    @Test void distinctPostgreSqlMicrosecondsInsideOneMillisecondAreNotSkipped(){
        try(var f=new Fixture()){
            f.add(NOW.minusNanos(2000));f.add(NOW.minusNanos(1000));f.add(NOW);f.add(NOW);
            assertThat(f.drain(ChronologicalFeedPage.Kind.FOLLOWING,1)).containsExactlyElementsOf(f.expected());
        }
    }

    @Test void voluntaryHideMuteAndCurrentProjectionProduceTrueVisibleOrder(){
        try(var f=new Fixture()){
            for(int i=0;i<9;i++)f.add(NOW.minusSeconds(i));
            var expected=f.expected();
            when(f.negative.hiddenPostIds(f.owner)).thenReturn(List.of(expected.get(0)));
            when(f.filter.mutedAmong(eq(f.owner),any())).thenReturn(Set.of(expected.get(1)));
            f.views.remove(expected.get(2));
            var first=f.read(ChronologicalFeedPage.Kind.FOLLOWING,null,2);
            assertThat(first.items()).extracting(PostView::id).containsExactly(expected.get(3),expected.get(4));
            assertThat(first.followedSharePercent()).isEqualTo(100);
            assertThat(first.rankingVersion()).isZero();
            assertThat(f.drain(ChronologicalFeedPage.Kind.FOLLOWING,2))
                    .containsExactlyElementsOf(expected.subList(3,expected.size()));
        }
    }

    @Test void exactLimitAndTrueEmptyPageHaveNullCursor(){
        try(var f=new Fixture()){
            f.add(NOW);f.add(NOW.minusSeconds(1));
            var all=f.read(ChronologicalFeedPage.Kind.FRIENDS,null,2);
            assertThat(all.items()).hasSize(2);assertThat(all.nextCursor()).isNull();
            when(f.negative.hiddenPostIds(f.owner)).thenReturn(f.expected());
            var empty=f.read(ChronologicalFeedPage.Kind.FRIENDS,null,2);
            assertThat(empty.items()).isEmpty();assertThat(empty.nextCursor()).isNull();
        }
    }

    @Test void currentRelationshipChangeDoesNotRetainOldAuthorMembership(){
        try(var f=new Fixture()){
            f.seed();var first=f.read(ChronologicalFeedPage.Kind.FOLLOWING,null,1);
            when(f.social.activeFolloweeIdsByReach(eq(f.owner),anyInt())).thenReturn(List.of());
            var next=f.read(ChronologicalFeedPage.Kind.FOLLOWING,first.nextCursor(),1);
            assertThat(next.items()).isEmpty();assertThat(next.nextCursor()).isNull();
            assertThat(f.drain(ChronologicalFeedPage.Kind.FRIENDS,1)).containsExactlyElementsOf(f.expected());
        }
    }

    @Test void exactCurrentEndpointScopeAndPageSizeChange(){
        try(var f=new Fixture()){
            f.seed();var first=f.read(ChronologicalFeedPage.Kind.FOLLOWING,null,1);
            assertThatThrownBy(()->f.read(ChronologicalFeedPage.Kind.FRIENDS,first.nextCursor(),1))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            var next=f.read(ChronologicalFeedPage.Kind.FOLLOWING,first.nextCursor(),2);
            assertThat(next.items()).extracting(PostView::id).containsExactlyElementsOf(f.expected().subList(1,3));
            assertThat(next.nextCursor()).isNull();
        }
    }

    @Test void boundedVoluntaryFiltersWithNoVisibleBoundaryAreExplicitlyUnavailable(){
        try(var f=new Fixture()){
            for(int i=0;i<501;i++)f.add(NOW.minusSeconds(i));
            var expected=f.expected();
            when(f.negative.hiddenPostIds(f.owner)).thenReturn(expected.subList(0,500));
            assertThatThrownBy(()->f.read(ChronologicalFeedPage.Kind.FOLLOWING,null,2))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
        }
    }

    @Test void boundedShortVisiblePageCanContinueWithoutDiscardingOlderPost(){
        try(var f=new Fixture()){
            for(int i=0;i<501;i++)f.add(NOW.minusSeconds(i));
            var expected=f.expected();
            when(f.negative.hiddenPostIds(f.owner)).thenReturn(expected.subList(1,500));
            var first=f.read(ChronologicalFeedPage.Kind.FOLLOWING,null,2);
            assertThat(first.items()).extracting(PostView::id).containsExactly(expected.getFirst());
            assertThat(first.nextCursor()).isNotBlank();
            var second=f.read(ChronologicalFeedPage.Kind.FOLLOWING,first.nextCursor(),2);
            assertThat(second.items()).extracting(PostView::id).containsExactly(expected.getLast());
            assertThat(second.nextCursor()).isNull();
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID(),author=UUID.randomUUID();
        final NexoraPrincipal viewer=new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(Role.USER),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),null,null,"en","IN");
        final JdbcTemplate jdbc;
        final org.hibernate.SessionFactory emf;
        final TransactionTemplate tx;
        final FeedService feed;
        final ChronologicalFeedPageService pages;
        final SocialGraph social=mock(SocialGraph.class);
        final NegativeSignalRepository negative=mock(NegativeSignalRepository.class);
        final MutedKeywordFilter filter=mock(MutedKeywordFilter.class);
        final PostFeedHydration hydration=mock(PostFeedHydration.class);
        final Map<UUID,PostView> views=new HashMap<>();
        @SuppressWarnings("unchecked")
        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(TimelineEntryEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);
            manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var timeline=factory.getRepository(TimelineEntryRepository.class);
            when(social.friendIds(eq(owner),anyInt())).thenReturn(List.of(author));
            when(social.activeFolloweeIdsByReach(eq(owner),anyInt())).thenReturn(List.of(author));
            when(hydration.hydrate(eq(viewer),any())).thenAnswer(call->{
                List<UUID> ids=call.getArgument(1);return ids.stream().map(views::get).filter(Objects::nonNull).toList();
            });
            ObjectProvider<MutedKeywordFilter> filters=mock(ObjectProvider.class);
            when(filters.getIfAvailable()).thenReturn(filter);
            var conversations=mock(FeedConversationModel.class);
            when(conversations.current()).thenReturn(FeedConversationModel.Snapshot.EMPTY);
            feed=new FeedService(timeline,mock(PullAuthorRepository.class),negative,mock(SeenMarkerRepository.class),
                    mock(PostAccess.class),hydration,social,mock(PrivacyDecisionService.class),mock(ContentSafety.class),
                    new FeedRanker(PropertiesFixture.defaults()),mock(RateLimiter.class),PropertiesFixture.defaults(),
                    Clock.fixed(NOW,ZoneOffset.UTC),mock(com.nexora.posts.api.PostCandidates.class),
                    mock(com.nexora.posts.api.HashtagFollows.class),mock(com.nexora.profiles.api.InterestProfile.class),
                    mock(com.nexora.moderation.api.ReachLimits.class),mock(com.nexora.communities.api.CommunityAccess.class),
                    mock(ObjectProvider.class),mock(RankingVariantSelector.class),mock(FeedExperimentRecorder.class),
                    conversations,filters);
            Clock clock=Clock.fixed(NOW,ZoneOffset.UTC);
            pages=new ChronologicalFeedPageService(feed,new SignedCursor(PropertiesFixture.defaults(),clock),clock);
        }
        void seed(){add(NOW);add(NOW);add(NOW.minusSeconds(1));}
        void add(Instant time){
            UUID id=UUID.randomUUID();
            jdbc.update("INSERT INTO feed_timeline_entry(user_id,post_id,author_id,post_created_at,source) VALUES (?,?,?,?, 'FOLLOW')",
                    owner,id,author,Timestamp.from(time));
            var view=mock(PostView.class);
            when(view.id()).thenReturn(id);when(view.createdAt()).thenReturn(time);when(view.audience()).thenReturn("PUBLIC");
            views.put(id,view);
        }
        List<UUID> expected(){
            return jdbc.queryForList("SELECT post_id FROM feed_timeline_entry WHERE user_id=? ORDER BY post_created_at DESC,post_id DESC",UUID.class,owner);
        }
        ChronologicalFeedPage read(ChronologicalFeedPage.Kind kind,String cursor,int limit){
            return tx.execute(s->{
                CurrentPrincipal.set(viewer);
                try{
                    var controller=new ChronologicalFeedPageController(pages);
                    return kind==ChronologicalFeedPage.Kind.FOLLOWING
                            ? controller.chronologicalFollowingPage(limit,cursor)
                            : controller.chronologicalFriendsPage(limit,cursor);
                }finally{CurrentPrincipal.clear();}
            });
        }
        List<UUID> drain(ChronologicalFeedPage.Kind kind,int limit){
            var all=new ArrayList<UUID>();String cursor=null;
            for(int i=0;i<1000;i++){
                var page=read(kind,cursor,limit);
                all.addAll(page.items().stream().map(PostView::id).toList());
                cursor=page.nextCursor();
                if(cursor==null)return all;
            }
            throw new AssertionError("Unexpected signed continuation cycle");
        }
        List<UUID> legacyDrain(FeedKind kind){
            var all=new ArrayList<UUID>();Instant before=null;
            for(int i=0;i<10;i++){
                Instant previous=before;var page=tx.execute(s->feed.read(viewer,kind,previous,1));
                all.addAll(page.items().stream().map(PostView::id).toList());before=page.nextCursor();
                if(before==null)return all;
            }
            throw new AssertionError("Unexpected legacy continuation cycle");
        }
        @Override public void close(){jdbc.update("DELETE FROM feed_timeline_entry WHERE user_id=?",owner);emf.close();}
    }
}
