package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostEvents;
import com.nexora.posts.api.PostDeleted;
import com.nexora.posts.infrastructure.*;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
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

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Ordinary owner plain-repost desired-state consistency on real disposable rows. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PlainRepostLifecycleDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00Z");

    @Test void ordinaryTwoConcurrentUnsharesOnlyDecrementOnceAndKeepOtherRepost() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID root=f.post();
            UUID own=f.seedRepost(root,f.owner,"REPOST");
            UUID other=f.seedRepost(root,UUID.randomUUID(),"REPOST");
            var first=f.held(pool,()->f.service.unshare(f.actor,root));
            try{
                var second=pool.submit(()->f.tx.executeWithoutResult(s->f.service.unshare(f.actor,root)));
                assertThatThrownBy(()->second.get(400,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                first.release().countDown();first.future().get(30,TimeUnit.SECONDS);second.get(30,TimeUnit.SECONDS);
                assertThat(f.live(root).getShareCount()).isOne();
                assertThat(f.live(other).getKind()).isEqualTo(PostEntity.Kind.REPOST);
                assertThat(f.tx.<Optional<PostEntity>>execute(s->f.posts.findLive(own))).isEmpty();
                verify(f.events,times(1)).publish(any(PostDeleted.class));
            }finally{first.release().countDown();}
        }
    }

    @Test void ordinaryTwoConcurrentPlainSharesReturnSameDurableRepost() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID root=f.post();
            var written=new CountDownLatch(1);var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.share(f.actor,root,null,Audience.PUBLIC);
                written.countDown();await(release);return receipt;
            }));
            try{
                assertThat(written.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->f.tx.execute(s->f.service.share(f.actor,root,null,Audience.PUBLIC)));
                assertThatThrownBy(()->second.get(400,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                var a=first.get(30,TimeUnit.SECONDS);var b=second.get(30,TimeUnit.SECONDS);
                assertThat(a.id()).isEqualTo(b.id());
                assertThat(f.live(root).getShareCount()).isOne();
                assertThat(f.ownReposts(root)).isOne();
                verify(f.events,times(1)).publish(any(PostEvents.PostReposted.class));
            }finally{release.countDown();}
        }
    }

    @Test void ordinarySequentialUnshareLeavesQuoteAndOtherOwnPostUntouched() {
        try(var f=new Fixture()){
            UUID root=f.post();UUID own=f.seedRepost(root,f.owner,"REPOST");
            UUID quote=f.seedRepost(root,f.owner,"QUOTE");
            f.tx.executeWithoutResult(s->f.service.unshare(f.actor,root));
            f.tx.executeWithoutResult(s->f.service.unshare(f.actor,root));
            assertThat(f.live(root).getShareCount()).isOne();
            assertThat(f.live(quote).getKind()).isEqualTo(PostEntity.Kind.QUOTE);
            assertThat(f.tx.<Optional<PostEntity>>execute(s->f.posts.findLive(own))).isEmpty();
            verify(f.events,times(1)).publish(any(PostDeleted.class));
        }
    }

    @Test void ordinarySharesThroughRootAndRepostCardUseSameCanonicalLock() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID root=f.post();UUID other=f.seedRepost(root,UUID.randomUUID(),"REPOST");
            var written=new CountDownLatch(1);var release=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(tx->{
                var receipt=f.service.share(f.actor,root,null,Audience.PUBLIC);
                written.countDown();await(release);return receipt;
            }));
            try{
                assertThat(written.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->f.tx.execute(tx->f.service.share(f.actor,other,null,Audience.PUBLIC)));
                assertThatThrownBy(()->second.get(400,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30,TimeUnit.SECONDS).id()).isEqualTo(second.get(30,TimeUnit.SECONDS).id());
                assertThat(f.ownReposts(root)).isOne();
                assertThat(f.live(root).getShareCount()).isEqualTo(2);
                verify(f.events,times(1)).publish(any(PostEvents.PostReposted.class));
            }finally{release.countDown();}
        }
    }

    @Test void ordinaryUnshareThenNewShareReturnsOneCurrentRepost() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID root=f.post();UUID own=f.seedRepost(root,f.owner,"REPOST");
            var first=f.held(pool,()->f.service.unshare(f.actor,root));
            try{
                var second=pool.submit(()->f.tx.execute(tx->f.service.share(f.actor,root,null,Audience.PUBLIC)));
                assertThatThrownBy(()->second.get(400,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                first.release().countDown();first.future().get(30,TimeUnit.SECONDS);
                var current=second.get(30,TimeUnit.SECONDS);
                assertThat(current.id()).isNotEqualTo(own);
                assertThat(f.ownReposts(root)).isOne();
                assertThat(f.live(root).getShareCount()).isOne();
                verify(f.events,times(1)).publish(any(PostDeleted.class));
                verify(f.events,times(1)).publish(any(PostEvents.PostReposted.class));
            }finally{first.release().countDown();}
        }
    }

    @Test void ordinaryGenericOwnerDeleteWinningRepostRowDoesNotEmitDuplicateUnshare() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID root=f.post();UUID own=f.seedRepost(root,f.owner,"REPOST");
            var first=f.held(pool,()->f.service.delete(f.actor,own));
            try{
                var second=pool.submit(()->f.tx.executeWithoutResult(tx->f.service.unshare(f.actor,root)));
                assertThatThrownBy(()->second.get(400,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                first.release().countDown();first.future().get(30,TimeUnit.SECONDS);second.get(30,TimeUnit.SECONDS);
                assertThat(f.ownReposts(root)).isZero();
                verify(f.events,times(1)).publish(any(PostDeleted.class));
            }finally{first.release().countDown();}
        }
    }

    private static void await(CountDownLatch latch) {
        try { if(!latch.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout"); }
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }

    private static NexoraPrincipal principal(UUID owner) {
        return new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final NexoraPrincipal actor = principal(owner);
        final DomainEventPublisher events = mock(DomainEventPublisher.class);
        final MediaAccess media = mock(MediaAccess.class);
        final List<UUID> ids = new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PostRepository posts;
        final PostService service;

        @SuppressWarnings("unchecked")
        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            posts = factory.getRepository(PostRepository.class);
            var entities = factory.getRepository(PostEntityRefRepository.class);
            var props = PropertiesFixture.defaults();
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var accounts = mock(AccountDirectory.class);
            when(accounts.findById(owner)).thenReturn(Optional.of(new AccountDirectory.Account(owner,
                    "fixture","Fixture", NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                    "en","UTC","ROW",null,false,false)));
            var extractor = mock(PostEntityExtractor.class);
            when(extractor.extract(any(),any(),any())).thenReturn(
                    new PostEntityExtractor.Extraction(List.of(),List.of()));
            var linkGuard = mock(LinkGuard.class);
            when(linkGuard.check(any(),any(),any())).thenReturn(new LinkGuard.Result(false,List.of()));
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            var privacy=mock(PrivacyDecisionService.class);
            when(privacy.settingsOf(owner)).thenReturn(com.nexora.privacy.api.PrivacySettings.defaults(owner,false));
            var visibility=mock(PostVisibility.class);
            when(visibility.decide(any(),any())).thenReturn(com.nexora.privacy.api.PrivacyDecision.allow());
            service = new PostService(posts,entities,mock(CustomAudienceMemberRepository.class),mock(PostMediaRepository.class),
                    extractor,privacy,new VisibilityEvaluator(),visibility,
                    accounts,mock(ViewerReactions.class),media,mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class),mock(PollService.class),mock(RateLimiter.class),events,
                    mock(CommunityAccess.class),mock(PageAccess.class),clock,props,limits,mock(HashtagStore.class),
                    mock(SocialGraph.class),new SignedCursor(props,clock),new PostSchedulingProperties(true,null,null,0,0,null),
                    linkGuard,mock(ObjectProvider.class),mock(LinkPreviewStore.class),mock(LinkPreviewEnqueuer.class));
        }

        UUID post() {
            UUID id = UUID.randomUUID();
            ids.add(id);
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,kind,body,audience,state,created_at,updated_at)
                    VALUES (?,?,'TEXT','Origin fixture','PUBLIC','PUBLISHED',?,?)
                    """, id, owner, java.sql.Timestamp.from(NOW.minusSeconds(60)),
                    java.sql.Timestamp.from(NOW.minusSeconds(60)));
            return id;
        }

        UUID seedRepost(UUID root,UUID actor,String kind) {
            UUID id=UUID.randomUUID();ids.add(id);
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,kind,body,audience,state,original_post_id,created_at,updated_at)
                    VALUES (?,?,?,?,'PUBLIC','PUBLISHED',?,?,?)
                    """,id,actor,kind,kind.equals("QUOTE")?"Synthetic quote":null,root,
                    java.sql.Timestamp.from(NOW.minusSeconds(30)),java.sql.Timestamp.from(NOW.minusSeconds(30)));
            jdbc.update("UPDATE posts_post SET share_count=share_count+1 WHERE id=?",root);
            return id;
        }

        int ownReposts(UUID root){
            return jdbc.queryForObject("SELECT count(*) FROM posts_post WHERE original_post_id=? AND author_id=? AND kind='REPOST' AND deleted_at IS NULL",Integer.class,root,owner);
        }
        record Held(Future<?> future,CountDownLatch release){}
        Held held(ExecutorService pool,Runnable write){
            var wrote=new CountDownLatch(1);var release=new CountDownLatch(1);
            var future=pool.submit(()->tx.executeWithoutResult(s->{write.run();wrote.countDown();await(release);}));
            await(wrote);return new Held(future,release);
        }

        PostEntity live(UUID id) {
            return tx.execute(s -> posts.findLive(id).orElseThrow());
        }

        @Override public void close() {
            jdbc.update("DELETE FROM posts_post WHERE original_post_id IN (SELECT id FROM posts_post WHERE author_id=?)",owner);
            jdbc.update("DELETE FROM posts_post WHERE author_id=?",owner);
            ids.forEach(id -> jdbc.update("DELETE FROM posts_post WHERE id=?",id));
            emf.close();
        }
    }
}
