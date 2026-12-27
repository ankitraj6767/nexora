package com.nexora.comments.domain;

import com.nexora.comments.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.domain.*;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.*;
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

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommentErasurePostCounterDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00Z");

    @Test
    void exactLivePublishedOwnRowsDecrementPerPostAndOtherRepliesSurviveRetry() {
        try (var f = new Fixture()) {
            UUID owner = UUID.randomUUID(), first = f.post(4), second = f.post(2);
            UUID root = f.comment(first, f.postAuthor, null, null, 0, "PUBLISHED", false, 1);
            f.comment(first, owner, root, root, 1, "PUBLISHED", false, 0);
            UUID ownRoot = f.comment(first, owner, null, null, 0, "PUBLISHED", false, 1);
            UUID foreignChild = f.comment(first, f.postAuthor, ownRoot, ownRoot, 1, "PUBLISHED", false, 0);
            f.comment(first, owner, null, null, 0, "HELD", false, 0);
            f.comment(first, owner, null, null, 0, "HIDDEN", false, 0);
            f.comment(first, owner, null, null, 0, "PUBLISHED", true, 0);
            f.comment(second, f.postAuthor, null, null, 0, "PUBLISHED", false, 0);
            f.comment(second, owner, null, null, 0, "PUBLISHED", false, 0);
            f.tx.executeWithoutResult(s -> {
                assertThat(f.eraser.erase(owner).rowsRemoved()).isEqualTo(6);
                s.setRollbackOnly();
            });
            assertThat(f.count(first)).isEqualTo(4);
            assertThat(f.count(second)).isEqualTo(2);
            assertThat(f.published(first)).isEqualTo(4);
            assertThat(f.published(second)).isEqualTo(2);
            var removed = f.tx.execute(s -> f.eraser.erase(owner));
            assertThat(removed.rowsRemoved()).isEqualTo(6);
            assertThat(f.count(first)).isEqualTo(2);
            assertThat(f.count(second)).isEqualTo(1);
            assertThat(f.published(first)).isEqualTo(2);
            assertThat(f.published(second)).isEqualTo(1);
            assertThat(f.jdbc.queryForMap("SELECT parent_comment_id,root_comment_id,depth FROM comments_comment WHERE id=?",foreignChild))
                    .containsEntry("parent_comment_id",null).containsEntry("root_comment_id",ownRoot);
            // The surviving direct parent loses exactly the erased published child.
            assertThat(f.jdbc.queryForObject("SELECT reply_count FROM comments_comment WHERE id=?",Integer.class,root)).isZero();
            assertThat(f.tx.execute(s -> f.eraser.erase(owner)).rowsRemoved()).isZero();
            assertThat(f.count(first)).isEqualTo(2);
            assertThat(f.count(second)).isOne();
        }
    }

    @Test
    void normalCommentWriteAndErasureMergeInEitherPostCounterLockOrder() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            for (boolean eraseFirst : List.of(true,false)) {
                UUID owner = UUID.randomUUID(), post = f.post(1);
                f.comment(post,owner,null,null,0,"PUBLISHED",false,0);
                var held = new CountDownLatch(1);
                var started = new CountDownLatch(1);
                var release = new CountDownLatch(1);
                Runnable erase = () -> f.eraser.erase(owner);
                Runnable create = () -> f.comments.create(principal(f.postAuthor),post,null,"Concurrent synthetic comment");
                var first = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                    (eraseFirst ? erase : create).run();
                    held.countDown();
                    await(release);
                }));
                try {
                    assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                    var second = pool.submit(() -> {
                        started.countDown();
                        f.tx.executeWithoutResult(s -> (eraseFirst ? create : erase).run());
                    });
                    assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
                    assertThatThrownBy(() -> second.get(250,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                    release.countDown();
                    first.get(30,TimeUnit.SECONDS);second.get(30,TimeUnit.SECONDS);
                    assertThat(f.count(post)).isOne();
                    assertThat(f.published(post)).isOne();
                    assertThat(f.tx.execute(s -> f.eraser.erase(owner)).rowsRemoved()).isZero();
                    assertThat(f.count(post)).isOne();
                } finally { release.countDown(); }
            }
        }
    }

    @Test
    void competingSameOwnerErasuresOnlyOneCountsAndStaleManagedPostEditCannotClobberDelta() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID owner=UUID.randomUUID(), post=f.post(2);
            f.comment(post,owner,null,null,0,"PUBLISHED",false,0);
            f.comment(post,f.postAuthor,null,null,0,"PUBLISHED",false,0);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);var started=new CountDownLatch(1);
            var first=pool.submit(() -> f.tx.execute(s -> {
                var result=f.eraser.erase(owner);
                held.countDown();await(release);return result;
            }));
            try {
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(() -> {
                    started.countDown();return f.tx.execute(s -> f.eraser.erase(owner));
                });
                assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> second.get(250,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30,TimeUnit.SECONDS).rowsRemoved()).isOne();
                assertThat(second.get(30,TimeUnit.SECONDS).rowsRemoved()).isZero();
                assertThat(f.count(post)).isOne();
            } finally { release.countDown(); }

            UUID laterOwner=UUID.randomUUID(), later=f.post(2);
            f.comment(later,laterOwner,null,null,0,"PUBLISHED",false,0);
            f.comment(later,f.postAuthor,null,null,0,"PUBLISHED",false,0);
            var loaded=new CountDownLatch(1);var erased=new CountDownLatch(1);
            var edit=pool.submit(() -> f.tx.executeWithoutResult(s -> {
                PostEntity stale=f.postRepo.findLive(later).orElseThrow();
                assertThat(stale.getCommentCount()).isEqualTo(2);
                loaded.countDown();await(erased);
                stale.edit("Edited synthetic body",null,NOW);
                f.em.flush();
            }));
            try {
                assertThat(loaded.await(20,TimeUnit.SECONDS)).isTrue();
                assertThat(f.tx.execute(s -> f.eraser.erase(laterOwner)).rowsRemoved()).isOne();
                assertThat(f.count(later)).isOne();
                erased.countDown();edit.get(30,TimeUnit.SECONDS);
                assertThat(f.jdbc.queryForObject("SELECT body FROM posts_post WHERE id=?",String.class,later)).isEqualTo("Edited synthetic body");
                assertThat(f.count(later)).isOne();
                assertThat(f.published(later)).isOne();
            } finally { erased.countDown(); }
        }
    }

    @Test
    void ordinarySoftDeleteAndPhysicalErasureOfSameRowNeverDoubleDecrementOtherComment() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            for (boolean eraseFirst : List.of(true,false)) {
                UUID owner=UUID.randomUUID(), post=f.post(2);
                UUID target=f.comment(post,owner,null,null,0,"PUBLISHED",false,0);
                f.comment(post,f.postAuthor,null,null,0,"PUBLISHED",false,0);
                var held=new CountDownLatch(1);var release=new CountDownLatch(1);var started=new CountDownLatch(1);
                Runnable erase=() -> f.eraser.erase(owner);
                Runnable ordinary=() -> f.comments.delete(principal(owner),target);
                var first=pool.submit(() -> f.tx.executeWithoutResult(s -> {
                    (eraseFirst ? erase : ordinary).run();held.countDown();await(release);
                }));
                try {
                    assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                    var second=pool.submit(() -> {
                        started.countDown();
                        f.tx.executeWithoutResult(s -> (eraseFirst ? ordinary : erase).run());
                    });
                    assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
                    assertThatThrownBy(() -> second.get(250,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                    release.countDown();
                    first.get(30,TimeUnit.SECONDS);
                    try {
                        second.get(30,TimeUnit.SECONDS);
                    } catch (ExecutionException e) {
                        assertThat(eraseFirst).isTrue();
                        Throwable cause=e.getCause();
                        boolean expected=false;
                        while (cause!=null) {
                            if (cause instanceof com.nexora.platform.error.NexoraException x) {
                                expected=x.code()==com.nexora.platform.error.ErrorCode.COMMENT_NOT_FOUND;
                            } else if (cause instanceof org.springframework.orm.ObjectOptimisticLockingFailureException
                                    || cause instanceof jakarta.persistence.OptimisticLockException
                                    || cause instanceof org.hibernate.StaleStateException) {
                                expected=true;
                            }
                            if (expected) break;
                            cause=cause.getCause();
                        }
                        assertThat(expected).as("only a stale/missing ordinary delete can lose to physical erasure").isTrue();
                    }
                    assertThat(f.count(post)).isOne();
                    assertThat(f.published(post)).isOne();
                    assertThat(f.tx.execute(s -> f.eraser.erase(owner)).rowsRemoved()).isZero();
                } finally { release.countDown(); }
            }
        }
    }

    @Test
    void unexpectedNewPostAfterDiscoveryAbortsWithoutAnyDeltaThenRetryIsExact() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID owner=UUID.randomUUID(), first=f.post(1), second=f.post(1);
            f.comment(first,owner,null,null,0,"PUBLISHED",false,0);
            var locked=new CountDownLatch(1);var release=new CountDownLatch(1);
            var blocker=pool.submit(() -> f.tx.executeWithoutResult(s -> {
                f.commentRepo.lockPostWrites(first);
                locked.countDown();await(release);
            }));
            try {
                assertThat(locked.await(20,TimeUnit.SECONDS)).isTrue();
                var erasure=pool.submit(() -> f.tx.execute(s -> f.eraser.erase(owner)));
                f.awaitAdvisoryWait();
                // Deliberately bypass the current writer in this disposable fixture to model an old/in-flight replica.
                f.comment(second,owner,null,null,0,"PUBLISHED",false,0);
                release.countDown();blocker.get(30,TimeUnit.SECONDS);
                assertThatThrownBy(() -> erasure.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e -> assertThat(e.getCause()).isInstanceOf(IllegalStateException.class)
                                .hasMessageContaining("unlocked post"));
                assertThat(f.count(first)).isOne(); assertThat(f.count(second)).isOne();
                assertThat(f.published(first)).isOne(); assertThat(f.published(second)).isOne();
                assertThat(f.tx.execute(s -> f.eraser.erase(owner)).rowsRemoved()).isEqualTo(2);
                assertThat(f.count(first)).isZero(); assertThat(f.count(second)).isZero();
            } finally { release.countDown(); }
        }
    }

    @Test
    void writerWaitingForPostLockRereadsCurrentActorStateBeforeAnyWrite() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID post=f.post(0);
            var locked=new CountDownLatch(1);var release=new CountDownLatch(1);
            var blocker=pool.submit(() -> f.tx.executeWithoutResult(s -> {
                f.commentRepo.lockPostWrites(post);
                locked.countDown();await(release);
            }));
            try {
                assertThat(locked.await(20,TimeUnit.SECONDS)).isTrue();
                var write=pool.submit(() -> f.tx.execute(s ->
                        f.comments.create(principal(f.postAuthor),post,null,"Never written synthetic comment")));
                f.awaitAdvisoryWait();
                verify(f.accounts,never()).lockStateForSecurityChange(f.postAuthor);
                when(f.accounts.lockStateForSecurityChange(f.postAuthor))
                        .thenReturn(Optional.of(NexoraPrincipal.AccountState.DELETION_PENDING));
                release.countDown();blocker.get(30,TimeUnit.SECONDS);
                assertThatThrownBy(() -> write.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e -> assertThat(e.getCause()).isInstanceOfSatisfying(
                                com.nexora.platform.error.NexoraException.class,
                                n -> assertThat(n.code()).isEqualTo(com.nexora.platform.error.ErrorCode.ACCOUNT_RESTRICTED)));
                assertThat(f.count(post)).isZero();assertThat(f.published(post)).isZero();
            } finally { release.countDown(); }
        }
    }

    static void await(CountDownLatch latch) {
        try { if (!latch.await(30,TimeUnit.SECONDS)) throw new IllegalStateException("Synthetic concurrency barrier timeout"); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new IllegalStateException(e); }
    }

    static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }

    static final class Fixture implements AutoCloseable {
        final javax.sql.DataSource ds=ThrowawayPostgres.dataSource();
        final JdbcTemplate jdbc=new JdbcTemplate(ds);
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx;
        final PostRepository postRepo;
        final CommentAccountErasure eraser;
        final CommentRepository commentRepo;
        final AccountDirectory accounts=mock(AccountDirectory.class);
        final CommentService comments;
        final CommentControlRepository controls=mock(CommentControlRepository.class);
        final UUID postAuthor=UUID.randomUUID();
        final List<UUID> postsMade=new ArrayList<>();

        Fixture() {
            var cfg=new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class)
                    .addAnnotatedClass(CommentEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            tx=new TransactionTemplate(manager);
            em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            postRepo=factory.getRepository(PostRepository.class);
            var postAccess=spy(new PostAccessService(postRepo,mock(PostEntityRefRepository.class),mock(PostVisibility.class)));
            // Only the synthetic post visibility is supplied; the counter path is actual PostAccessService/JPA SQL.
            doAnswer(call -> Optional.of(new PostAccess.PostFacts(call.getArgument(1),postAuthor,PostEntity.ReplySettings.EVERYONE)))
                    .when(postAccess).resolveForActor(any(),any());
            eraser=new CommentAccountErasure(new TableEraser(jdbc),new CommentErasureStore(jdbc),postAccess);
            var repo=factory.getRepository(CommentRepository.class);
            commentRepo=repo;
            when(accounts.lockStateForSecurityChange(any())).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
            var props=PropertiesFixture.defaults();
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            var limits=mock(EffectiveLimits.class);when(limits.current()).thenReturn(props.limits());
            var keywords=mock(MutedKeywords.class);when(keywords.matcherFor(any(),any())).thenReturn(MutedKeywordMatcher.NONE);
            var gate=new CommentReaderGate(repo,postAccess,mock(CommentSafety.class),mock(SocialGraph.class));
            var privacy=mock(PrivacyDecisionService.class);
            when(privacy.relationshipFor(any(),any())).thenAnswer(call -> new Relationship(
                    ((NexoraPrincipal)call.getArgument(0)).userId(), call.getArgument(1), false,false,false,false,false,false,false,false,-1));
            comments=new CommentService(repo,controls,postAccess,privacy,
                    gate,accounts,mock(ViewerReactions.class),mock(RateLimiter.class),
                    mock(DomainEventPublisher.class),clock,props,limits,new SignedCursor(props,clock),mock(LinkGuard.class),
                    mock(InteractionLimits.class),keywords);
        }

        UUID post(int count) {
            UUID id=UUID.randomUUID();postsMade.add(id);
            jdbc.update("INSERT INTO posts_post(id,author_id,body,comment_count) VALUES (?,?,?,?)",
                    id,postAuthor,"Synthetic post",count);
            return id;
        }

        UUID comment(UUID post,UUID owner,UUID parent,UUID root,int depth,String state,boolean deleted,int replies) {
            UUID id=UUID.randomUUID();
            jdbc.update("""
                    INSERT INTO comments_comment(id,post_id,author_id,parent_comment_id,root_comment_id,depth,
                                                      body,state,deleted_at,reply_count)
                    VALUES (?,?,?,?,?,?,?,?,?,?)
                    """,id,post,owner,parent,root,depth,"Synthetic comment",state,
                    deleted ? java.sql.Timestamp.from(NOW) : null,replies);
            return id;
        }

        int count(UUID post) { return jdbc.queryForObject("SELECT comment_count FROM posts_post WHERE id=?",Integer.class,post); }
        long published(UUID post) { return jdbc.queryForObject("""
                SELECT COUNT(*) FROM comments_comment WHERE post_id=? AND state='PUBLISHED' AND deleted_at IS NULL
                """,Long.class,post); }

        void awaitAdvisoryWait() throws Exception {
            long cutoff=System.nanoTime()+TimeUnit.SECONDS.toNanos(15);
            while (System.nanoTime()<cutoff) {
                if (Boolean.TRUE.equals(jdbc.queryForObject(
                        "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted)",Boolean.class))) return;
                Thread.sleep(20); // test-only: wait for observed PostgreSQL lock, not speculative timing
            }
            throw new AssertionError("Expected synthetic advisory waiter was not observed");
        }

        @Override public void close() {
            try { emf.close(); }
            finally {
                postsMade.forEach(id -> {
                    jdbc.update("DELETE FROM comments_comment WHERE post_id=?",id);
                    jdbc.update("DELETE FROM posts_post WHERE id=?",id);
                });
            }
        }
    }
}
