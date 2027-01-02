package com.nexora.feed.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.feed.api.FeedKind;
import com.nexora.feed.api.CommunityFeedPage;
import com.nexora.feed.web.CommunityFeedPageController;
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
import com.nexora.posts.domain.PostCandidateService;
import com.nexora.posts.domain.PostEntity;
import com.nexora.posts.domain.PostEntityRef;
import com.nexora.posts.infrastructure.*;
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

/** Ordinary all-public member community feed pagination with actual disposable posts queries. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityFeedPageDbTest {
    private static final Instant NOW=Instant.parse("2027-01-02T08:00:00.123456Z");

    @Test void equalTimestampPostsAcrossCurrentCommunitiesAreAllReachable(){
        try(var f=new Fixture()){
            f.seed();
            assertThat(f.drain(1)).containsExactlyElementsOf(f.expected());
        }
    }

    @Test void untiedCommunityPagesRemainOrdered(){
        try(var f=new Fixture()){
            f.add(f.first,NOW.minusSeconds(2));f.add(f.second,NOW.minusSeconds(1));f.add(f.first,NOW);
            assertThat(f.legacyDrain()).containsExactlyElementsOf(f.expected());
        }
    }

    @Test void legacyTimestampRouteRemainsUnchanged(){
        try(var f=new Fixture()){
            f.seed();var expected=f.expected();
            assertThat(f.legacyDrain()).containsExactly(expected.getFirst(),expected.getLast());
        }
    }

    @Test void completeTieAndSubMillisecondOrderRemainExact(){
        try(var f=new Fixture()){
            f.add(f.first,NOW.minusNanos(2000));f.add(f.second,NOW.minusNanos(1000));
            f.add(f.first,NOW);f.add(f.second,NOW);
            assertThat(f.drain(1)).containsExactlyElementsOf(f.expected());
        }
    }

    @Test void currentMembershipChangeAppliesToContinuation(){
        try(var f=new Fixture()){
            UUID newest=f.add(f.first,NOW.plusSeconds(1));
            f.add(f.first,NOW);
            UUID stillMember=f.add(f.second,NOW.minusSeconds(1));
            var a=f.read(null,1);
            assertThat(a.items()).extracting(PostView::id).containsExactly(newest);
            when(f.communities.membershipsOf(eq(f.owner),anyInt())).thenReturn(List.of(f.second));
            var b=f.read(a.nextCursor(),2);
            assertThat(b.items()).extracting(PostView::id).containsExactly(stillMember);
            assertThat(b.nextCursor()).isNull();
        }
    }

    @Test void voluntaryHideAndCurrentProjectionKeepExactOrderWithoutNewKeywordPolicy(){
        try(var f=new Fixture()){
            for(int i=0;i<8;i++)f.add(i%2==0?f.first:f.second,NOW.minusSeconds(i));
            var expected=f.expected();
            when(f.negative.hiddenPostIds(f.owner)).thenReturn(List.of(expected.get(0)));
            f.views.remove(expected.get(1));
            var first=f.read(null,2);
            assertThat(first.kind()).isEqualTo(CommunityFeedPage.Kind.COMMUNITIES);
            assertThat(first.items()).extracting(PostView::id).containsExactly(expected.get(2),expected.get(3));
            assertThat(first.followedSharePercent()).isZero();assertThat(first.rankingVersion()).isZero();
            assertThat(f.drain(2)).containsExactlyElementsOf(expected.subList(2,expected.size()));
            verifyNoInteractions(f.filter);
        }
    }

    @Test void exactLimitAndKnownEmptyHaveNullContinuation(){
        try(var f=new Fixture()){
            f.add(f.first,NOW);f.add(f.second,NOW.minusSeconds(1));
            var all=f.read(null,2);
            assertThat(all.items()).hasSize(2);assertThat(all.nextCursor()).isNull();
            when(f.negative.hiddenAuthorIds(f.owner)).thenReturn(List.of(f.author));
            var hidden=f.read(null,2);
            assertThat(hidden.items()).isEmpty();assertThat(hidden.nextCursor()).isNull();
            when(f.communities.membershipsOf(eq(f.owner),anyInt())).thenReturn(List.of());
            var none=f.read(null,2);
            assertThat(none.items()).isEmpty();assertThat(none.nextCursor()).isNull();
        }
    }

    @Test void archivedOrdinaryPostDoesNotReappearOnContinuation(){
        try(var f=new Fixture()){
            f.seed();var expected=f.expected();var first=f.read(null,1);
            UUID archived=expected.get(1);
            f.jdbc.update("UPDATE posts_post SET archived_at=? WHERE id=?",Timestamp.from(NOW),archived);
            var next=f.read(first.nextCursor(),2);
            assertThat(next.items()).extracting(PostView::id).containsExactly(expected.getLast());
            assertThat(next.nextCursor()).isNull();
        }
    }

    @Test void boundedNoVisibleCandidateIsUnavailableRatherThanFalseEnd(){
        try(var f=new Fixture()){
            for(int i=0;i<501;i++)f.add(i%2==0?f.first:f.second,NOW.minusSeconds(i));
            var expected=f.expected();
            when(f.negative.hiddenPostIds(f.owner)).thenReturn(expected.subList(0,500));
            assertThatThrownBy(()->f.read(null,2)).isInstanceOfSatisfying(NexoraException.class,
                    e->assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
        }
    }

    @Test void boundedShortVisiblePageContinuesToOlderPost(){
        try(var f=new Fixture()){
            for(int i=0;i<501;i++)f.add(i%2==0?f.first:f.second,NOW.minusSeconds(i));
            var expected=f.expected();
            when(f.negative.hiddenPostIds(f.owner)).thenReturn(expected.subList(1,500));
            var first=f.read(null,2);
            assertThat(first.items()).extracting(PostView::id).containsExactly(expected.getFirst());
            assertThat(first.nextCursor()).isNotBlank();
            var next=f.read(first.nextCursor(),2);
            assertThat(next.items()).extracting(PostView::id).containsExactly(expected.getLast());
            assertThat(next.nextCursor()).isNull();
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID(),author=UUID.randomUUID(),first=UUID.randomUUID(),second=UUID.randomUUID();
        final NexoraPrincipal viewer=new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(Role.USER),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),null,null,"en","IN");
        final JdbcTemplate jdbc;
        final org.hibernate.SessionFactory emf;
        final TransactionTemplate tx;
        final FeedService feed;
        final CommunityFeedPageService pages;
        final CommunityAccess communities=mock(CommunityAccess.class);
        final NegativeSignalRepository negative=mock(NegativeSignalRepository.class);
        final MutedKeywordFilter filter=mock(MutedKeywordFilter.class);
        final PostFeedHydration hydration=mock(PostFeedHydration.class);
        final Map<UUID,PostView> views=new HashMap<>();
        @SuppressWarnings("unchecked")
        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);
            manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var candidates=new PostCandidateService(factory.getRepository(PostRepository.class),mock(HashtagStore.class),
                    mock(RecommendedPostCandidateStore.class));
            when(communities.membershipsOf(eq(owner),anyInt())).thenReturn(List.of(first,second));
            when(hydration.hydrate(eq(viewer),any())).thenAnswer(call->{
                List<UUID> ids=call.getArgument(1);return ids.stream().map(views::get).filter(Objects::nonNull).toList();
            });
            ObjectProvider<MutedKeywordFilter> filters=mock(ObjectProvider.class);
            when(filters.getIfAvailable()).thenReturn(filter);
            var conversations=mock(FeedConversationModel.class);
            when(conversations.current()).thenReturn(FeedConversationModel.Snapshot.EMPTY);
            feed=new FeedService(mock(TimelineEntryRepository.class),mock(PullAuthorRepository.class),negative,mock(SeenMarkerRepository.class),
                    mock(PostAccess.class),hydration,mock(SocialGraph.class),mock(PrivacyDecisionService.class),mock(ContentSafety.class),
                    new FeedRanker(PropertiesFixture.defaults()),mock(RateLimiter.class),PropertiesFixture.defaults(),
                    Clock.fixed(NOW,ZoneOffset.UTC),candidates,mock(com.nexora.posts.api.HashtagFollows.class),
                    mock(com.nexora.profiles.api.InterestProfile.class),mock(com.nexora.moderation.api.ReachLimits.class),
                    communities,mock(ObjectProvider.class),mock(RankingVariantSelector.class),mock(FeedExperimentRecorder.class),
                    conversations,filters);
            Clock clock=Clock.fixed(NOW,ZoneOffset.UTC);
            pages=new CommunityFeedPageService(feed,new SignedCursor(PropertiesFixture.defaults(),clock),clock);
        }
        void seed(){add(first,NOW);add(second,NOW);add(first,NOW.minusSeconds(1));}
        UUID add(UUID community,Instant time){
            UUID id=UUID.randomUUID();
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,community_id,kind,body,audience,state,created_at,updated_at)
                    VALUES (?,?,?,'TEXT','Synthetic community feed','PUBLIC','PUBLISHED',?,?)
                    """,id,author,community,Timestamp.from(time),Timestamp.from(time));
            var view=mock(PostView.class);
            when(view.id()).thenReturn(id);when(view.createdAt()).thenReturn(time);when(view.audience()).thenReturn("PUBLIC");
            when(view.communityId()).thenReturn(community);views.put(id,view);return id;
        }
        List<UUID> expected(){
            return jdbc.queryForList("SELECT id FROM posts_post WHERE community_id IN (?,?) ORDER BY created_at DESC,id DESC",UUID.class,first,second);
        }
        CommunityFeedPage read(String cursor,int limit){
            return tx.execute(s->{
                CurrentPrincipal.set(viewer);
                try{return new CommunityFeedPageController(pages).communityFeedPage(limit,cursor);}
                finally{CurrentPrincipal.clear();}
            });
        }
        List<UUID> drain(int limit){
            var all=new ArrayList<UUID>();String cursor=null;
            for(int i=0;i<1000;i++){
                var page=read(cursor,limit);
                all.addAll(page.items().stream().map(PostView::id).toList());
                cursor=page.nextCursor();
                if(cursor==null)return all;
            }
            throw new AssertionError("Unexpected signed continuation cycle");
        }
        List<UUID> legacyDrain(){
            var all=new ArrayList<UUID>();Instant before=null;
            for(int i=0;i<10;i++){
                Instant previous=before;var page=tx.execute(s->feed.read(viewer,FeedKind.COMMUNITIES,previous,1));
                all.addAll(page.items().stream().map(PostView::id).toList());before=page.nextCursor();
                if(before==null)return all;
            }
            throw new AssertionError("Unexpected legacy continuation cycle");
        }
        @Override public void close(){jdbc.update("DELETE FROM posts_post WHERE author_id=?",author);emf.close();}
    }
}
