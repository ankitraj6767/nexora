package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.communities.api.CommunityRole;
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
import com.nexora.posts.api.PostCreated;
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
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Actual PostService operations on a migrated throwaway PostgreSQL database, not mocked lock results. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityHeldDecisionDbTest {

    @Test
    @SuppressWarnings("unchecked")
    void conflictingHeldDecisionsSerializeAndDoNotDoubleCountOrResurrect() throws Exception {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID community = UUID.randomUUID(), foreignCommunity = UUID.randomUUID(), authorId = UUID.randomUUID(),
                modOne = UUID.randomUUID(), modTwo = UUID.randomUUID(), stranger = UUID.randomUUID();
        UUID approveFirst = UUID.randomUUID(), sameApprove = UUID.randomUUID(), rejectFirst = UUID.randomUUID(),
                withdrawFirst = UUID.randomUUID(), approveThenWithdraw = UUID.randomUUID(), privacyRow = UUID.randomUUID();
        List<UUID> ids = List.of(approveFirst,sameApprove,rejectFirst,withdrawFirst,approveThenWithdraw,privacyRow);
        Instant now = Instant.parse("2026-12-01T10:00:00Z");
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
            var events = mock(DomainEventPublisher.class);
            var communities = mock(CommunityAccess.class);
            when(communities.canReadContent(any(), any())).thenReturn(true);
            for (UUID id : List.of(community, foreignCommunity)) {
                when(communities.roleOf(id, modOne)).thenReturn(Optional.of(CommunityRole.MODERATOR));
                when(communities.roleOf(id, modTwo)).thenReturn(Optional.of(CommunityRole.MODERATOR));
            }
            var clock = Clock.fixed(now, ZoneOffset.UTC);
            var service = new PostService(posts, entities, mock(CustomAudienceMemberRepository.class),
                    mock(PostMediaRepository.class), mock(PostEntityExtractor.class), mock(PrivacyDecisionService.class),
                    new VisibilityEvaluator(), mock(PostVisibility.class), mock(AccountDirectory.class),
                    mock(ViewerReactions.class), mock(MediaAccess.class), mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class), mock(PollService.class), mock(RateLimiter.class), events,
                    communities, mock(PageAccess.class), clock, props, limits, mock(HashtagStore.class),
                    mock(SocialGraph.class), new SignedCursor(props, clock),
                    new PostSchedulingProperties(true, null, null, 0, 0, null),
                    mock(LinkGuard.class), mock(ObjectProvider.class), mock(LinkPreviewStore.class),
                    mock(LinkPreviewEnqueuer.class));

            tx.executeWithoutResult(s -> ids.forEach(id -> em.persist(PostEntity.publishToCommunity(
                    id, authorId, PostEntity.Kind.TEXT, "Synthetic held fixture", Audience.PUBLIC,
                    PostEntity.ReplySettings.EVERYONE, true, "en", null, community, true, now))));
            NexoraPrincipal first = principal(modOne), second = principal(modTwo), author = principal(authorId);

            // Approval wins over rejection; the latter observes the now-published row and refuses.
            race(tx, jdbc, () -> service.approveCommunityPost(first, community, approveFirst),
                    () -> service.rejectCommunityPost(second, community, approveFirst), true);
            assertPublished(tx, posts, approveFirst);
            verify(events, times(1)).publish(isA(PostCreated.class));
            verify(communities, times(1)).adjustPostCount(community, 1);

            clearInvocations(events, communities);
            // Same-direction retry remains idempotent even when submitted while the first is uncommitted.
            race(tx, jdbc, () -> service.approveCommunityPost(first, community, sameApprove),
                    () -> service.approveCommunityPost(second, community, sameApprove), false);
            assertPublished(tx, posts, sameApprove);
            verify(events, times(1)).publish(isA(PostCreated.class));
            verify(communities, times(1)).adjustPostCount(community, 1);

            clearInvocations(events, communities);
            // Rejection won: the waiting approve cannot resurrect a deleted row or publish/count it.
            race(tx, jdbc, () -> service.rejectCommunityPost(first, community, rejectFirst),
                    () -> service.approveCommunityPost(second, community, rejectFirst), true);
            assertDeleted(jdbc, rejectFirst);
            verify(events, never()).publish(isA(PostCreated.class));
            verify(communities, never()).adjustPostCount(any(), anyInt());

            clearInvocations(events, communities);
            // Author's normal withdrawal is protected by the very same row lock.
            race(tx, jdbc, () -> service.delete(author, withdrawFirst),
                    () -> service.approveCommunityPost(second, community, withdrawFirst), true);
            assertDeleted(jdbc, withdrawFirst);
            verify(events, times(1)).publish(isA(PostDeleted.class));
            verify(events, never()).publish(isA(PostCreated.class));
            verify(communities, never()).adjustPostCount(any(), anyInt());

            clearInvocations(events, communities);
            // A later legitimate author delete still succeeds on the published row and emits its ordinary event.
            race(tx, jdbc, () -> service.approveCommunityPost(first, community, approveThenWithdraw),
                    () -> service.delete(author, approveThenWithdraw), false);
            assertDeleted(jdbc, approveThenWithdraw);
            verify(events, times(1)).publish(isA(PostCreated.class));
            verify(events, times(1)).publish(isA(PostDeleted.class));
            verify(communities, times(1)).adjustPostCount(community, 1);

            // A moderator of another community and a foreign author cannot lock the held row, even
            // while it is locked in the legitimate queue. They get ordinary indistinguishable 404s.
            var executor = Executors.newFixedThreadPool(2);
            CountDownLatch locked = new CountDownLatch(1), release = new CountDownLatch(1);
            try {
                Future<?> holder = executor.submit(() -> tx.executeWithoutResult(s -> {
                    assertThat(posts.lockCommunityPost(community, privacyRow)).containsExactly(privacyRow);
                    locked.countDown();
                    await(release);
                }));
                assertThat(locked.await(20,TimeUnit.SECONDS)).isTrue();
                Future<?> wrongCommunity = executor.submit(() -> tx.executeWithoutResult(s ->
                        service.approveCommunityPost(second, foreignCommunity, privacyRow)));
                assertNotFound(wrongCommunity, 5);
                Future<?> wrongAuthor = executor.submit(() -> tx.executeWithoutResult(s ->
                        service.delete(principal(stranger), privacyRow)));
                assertNotFound(wrongAuthor, 5);
                release.countDown();
                holder.get(20,TimeUnit.SECONDS);
                assertThat(tx.execute(s -> posts.findLive(privacyRow).orElseThrow()).isPendingApproval()).isTrue();
            } finally {
                release.countDown();
                executor.shutdownNow();
            }
        } finally {
            ids.forEach(id -> jdbc.update("DELETE FROM posts_post WHERE id=? AND author_id=?", id, authorId));
        }
    }

    private static void assertPublished(TransactionTemplate tx, PostRepository posts, UUID id) {
        assertThat(tx.execute(s -> posts.findLive(id).orElseThrow()).getState())
                .isEqualTo(PostEntity.State.PUBLISHED);
    }

    private static void assertDeleted(JdbcTemplate jdbc, UUID id) {
        assertThat(jdbc.queryForObject("SELECT count(*) FROM posts_post WHERE id=? AND deleted_at IS NOT NULL",
                Long.class, id)).isEqualTo(1L);
    }

    /** Hold the first transaction after its decision, prove the second backend is waiting on a database
     * lock, then commit. The state/event/counter assertions in each caller distinguish the terminal outcome.
     */
    private static void race(TransactionTemplate tx, JdbcTemplate jdbc, Runnable first, Runnable second,
                             boolean secondNotFound) throws Exception {
        var executor = Executors.newFixedThreadPool(2);
        CountDownLatch firstHeld = new CountDownLatch(1), secondStarted = new CountDownLatch(1),
                releaseFirst = new CountDownLatch(1);
        AtomicInteger secondPid = new AtomicInteger();
        try {
            Future<?> a = executor.submit(() -> tx.executeWithoutResult(s -> {
                first.run();
                firstHeld.countDown();
                await(releaseFirst);
            }));
            assertThat(firstHeld.await(20,TimeUnit.SECONDS)).isTrue();
            Future<?> b = executor.submit(() -> tx.executeWithoutResult(s -> {
                secondPid.set(jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                secondStarted.countDown();
                second.run();
            }));
            assertThat(secondStarted.await(20,TimeUnit.SECONDS)).isTrue();
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
            boolean waiting = false;
            while (System.nanoTime() < deadline && !b.isDone()) {
                List<String> types = jdbc.queryForList("SELECT wait_event_type FROM pg_stat_activity WHERE pid=?",
                        String.class, secondPid.get());
                if (types.contains("Lock")) {
                    waiting = true;
                    break;
                }
                Thread.sleep(25);
            }
            assertThat(waiting).as("the competing PostgreSQL connection is actually waiting on a row lock").isTrue();
            releaseFirst.countDown();
            a.get(20,TimeUnit.SECONDS);
            if (secondNotFound) assertNotFound(b,20);
            else b.get(20,TimeUnit.SECONDS);
        } finally {
            releaseFirst.countDown();
            executor.shutdownNow();
        }
    }

    private static void assertNotFound(Future<?> future, int seconds) {
        assertThatThrownBy(() -> future.get(seconds,TimeUnit.SECONDS))
                .isInstanceOfSatisfying(ExecutionException.class,e -> assertThat(e.getCause())
                        .isInstanceOfSatisfying(NexoraException.class,n -> assertThat(n.code()).isEqualTo(ErrorCode.POST_NOT_FOUND)));
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20,TimeUnit.SECONDS)) throw new AssertionError("fixture timed out");
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new AssertionError(e); }
    }
    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(userId,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
