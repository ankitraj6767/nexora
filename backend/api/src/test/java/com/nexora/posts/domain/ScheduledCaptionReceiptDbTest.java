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
import com.nexora.posts.api.PostView;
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

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ScheduledCaptionReceiptDbTest {
    @Test
    @SuppressWarnings("unchecked")
    void scheduledEditorAndPublisherRespectEachOtherAndRejectStaleSnapshots() throws Exception {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID owner = UUID.randomUUID(), editable = UUID.randomUUID(), editFirst = UUID.randomUUID(),
                publishFirst = UUID.randomUUID(), noCaption = UUID.randomUUID();
        List<UUID> ids = List.of(editable,editFirst,publishFirst,noCaption);
        Instant now = Instant.parse("2026-12-01T10:00:00Z"), due = now.minusSeconds(1);
        var jdbc = new JdbcTemplate(ds);
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var posts = factory.getRepository(PostRepository.class);
            var entities = factory.getRepository(PostEntityRefRepository.class);
            var props = PropertiesFixture.defaults();
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var accounts = mock(AccountDirectory.class);
            when(accounts.findById(owner)).thenReturn(Optional.of(new AccountDirectory.Account(owner,"fixture","Fixture",
                    NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.AgeBand.ADULT_18_PLUS,"en","UTC","ROW",null,false,false)));
            var extractor = mock(PostEntityExtractor.class);
            when(extractor.extract(any(),any(),any())).thenReturn(new PostEntityExtractor.Extraction(List.of(),List.of()));
            var linkGuard=mock(LinkGuard.class);
            when(linkGuard.check(any(),any(),any())).thenReturn(new LinkGuard.Result(false,List.of()));
            var events=mock(DomainEventPublisher.class);
            var clock=Clock.fixed(now, ZoneOffset.UTC);
            var service = new PostService(posts,entities,mock(CustomAudienceMemberRepository.class),mock(PostMediaRepository.class),
                    extractor,mock(PrivacyDecisionService.class),new VisibilityEvaluator(),mock(PostVisibility.class),
                    accounts,mock(ViewerReactions.class),mock(MediaAccess.class),mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class),mock(PollService.class),mock(RateLimiter.class),events,
                    mock(CommunityAccess.class),mock(PageAccess.class),clock,props,limits,mock(HashtagStore.class),
                    mock(SocialGraph.class),new SignedCursor(props,clock),new PostSchedulingProperties(true,null,null,0,0,null),
                    linkGuard,mock(ObjectProvider.class),mock(LinkPreviewStore.class),mock(LinkPreviewEnqueuer.class));
            tx.executeWithoutResult(s -> {
                for (UUID id : ids) {
                    boolean image=id.equals(noCaption);
                    var post=PostEntity.publish(id,owner,image?PostEntity.Kind.IMAGE:PostEntity.Kind.TEXT,
                            image?null:"Original fixture",Audience.PUBLIC,PostEntity.ReplySettings.EVERYONE,
                            true,"en",null,now.minusSeconds(60));
                    post.holdUntil(due);
                    em.persist(post);
                }
            });
            NexoraPrincipal actor=principal(owner);
            var revised=tx.execute(s -> service.editScheduledCaption(actor,editable,"Revised fixture","Original fixture",due));
            assertThat(revised.body()).isEqualTo("Revised fixture");
            assertThat(revised.scheduledFor()).isEqualTo(due);
            assertThat(revised.editedAt()).isNull();
            assertThatThrownBy(() -> tx.execute(s -> service.editScheduledCaption(actor,editable,"Stale fixture","Original fixture",due)))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
            assertThatThrownBy(() -> tx.execute(s -> service.editScheduledCaption(actor,editable,"Wrong time","Revised fixture",due.plusSeconds(1))))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
            assertThatThrownBy(() -> tx.execute(s -> service.editScheduledCaption(principal(UUID.randomUUID()),editable,"Other fixture","Revised fixture",due)))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
            assertThat(tx.execute(s -> service.editScheduledCaption(actor,noCaption,"New photo caption","",due)).body())
                    .isEqualTo("New photo caption");

            var executor=Executors.newFixedThreadPool(2);
            CountDownLatch editLocked=new CountDownLatch(1), allowEditCommit=new CountDownLatch(1),
                    publishedLocked=new CountDownLatch(1), allowPublishCommit=new CountDownLatch(1),
                    editStarted=new CountDownLatch(1);
            try {
                Future<PostView> editor=executor.submit(() -> tx.execute(s -> {
                    var result=service.editScheduledCaption(actor,editFirst,"Editor wins","Original fixture",due);
                    editLocked.countDown(); await(allowEditCommit); return result;
                }));
                assertThat(editLocked.await(20,TimeUnit.SECONDS)).isTrue();
                // The ordinary worker skips a row still owned by the scheduled editor.
                assertThat(executor.submit(() -> tx.execute(s -> service.publishDueOne(editFirst))).get(20,TimeUnit.SECONDS)).isFalse();
                allowEditCommit.countDown();
                assertThat(editor.get(20,TimeUnit.SECONDS).body()).isEqualTo("Editor wins");
                assertThat(tx.<Boolean>execute(s -> service.publishDueOne(editFirst))).isTrue();
                var published=tx.execute(s -> posts.findLive(editFirst).orElseThrow());
                assertThat(published.getState()).isEqualTo(PostEntity.State.PUBLISHED);
                assertThat(published.getBody()).isEqualTo("Editor wins");

                Future<Boolean> worker=executor.submit(() -> tx.execute(s -> {
                    boolean result=service.publishDueOne(publishFirst);
                    publishedLocked.countDown(); await(allowPublishCommit); return result;
                }));
                assertThat(publishedLocked.await(20,TimeUnit.SECONDS)).isTrue();
                Future<PostView> lateEdit=executor.submit(() -> {
                    editStarted.countDown();
                    return tx.execute(s -> service.editScheduledCaption(actor,publishFirst,"Too late","Original fixture",due));
                });
                assertThat(editStarted.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> lateEdit.get(150,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                allowPublishCommit.countDown();
                assertThat(worker.get(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> lateEdit.get(20,TimeUnit.SECONDS)).isInstanceOfSatisfying(ExecutionException.class,e ->
                        assertThat(e.getCause()).isInstanceOfSatisfying(NexoraException.class,n -> assertThat(n.code()).isEqualTo(ErrorCode.POST_NOT_FOUND)));
                var unchanged=tx.execute(s -> posts.findLive(publishFirst).orElseThrow());
                assertThat(unchanged.getState()).isEqualTo(PostEntity.State.PUBLISHED);
                assertThat(unchanged.getBody()).isEqualTo("Original fixture");
            } finally {
                allowEditCommit.countDown();allowPublishCommit.countDown();executor.shutdownNow();
            }
            // The pre-existing route retains its own published-post editing behavior.
            assertThat(tx.execute(s -> service.edit(actor,publishFirst,"Regular published edit")).body())
                    .isEqualTo("Regular published edit");
        } finally {
            ids.forEach(id -> jdbc.update("DELETE FROM posts_post WHERE id=? AND author_id=?",id,owner));
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20,TimeUnit.SECONDS)) throw new AssertionError("fixture timed out");
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new AssertionError(e); }
    }
    private static NexoraPrincipal principal(UUID owner) {
        return new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
