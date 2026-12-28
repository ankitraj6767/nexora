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

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Real disposable scheduled transition timing; event/media ports are synthetic. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ScheduledTimingDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00.123456789Z");

    @Test void ordinaryFailedWorkerDoesNotOverwriteOwnersNewFutureSchedule() {
        try(var f=new Fixture()){
            UUID id=f.scheduled(NOW.minusSeconds(1));
            doThrow(new IllegalStateException("synthetic outbox failure")).when(f.events).publish(any(PostCreated.class));
            assertThatThrownBy(()->f.tx.execute(s->f.service.publishDueOne(id))).isInstanceOf(IllegalStateException.class);
            assertThat(f.live(id).isScheduled()).isTrue();
            Instant newTime=Instant.parse("2026-12-02T16:00:00Z");
            var receipt=f.tx.execute(s->f.service.reschedule(f.actor,id,newTime));
            assertThat(receipt.scheduledFor()).isEqualTo(newTime);
            f.tx.executeWithoutResult(s->f.service.deferAfterFailure(id));
            assertThat(f.live(id).getScheduledFor()).isEqualTo(newTime);
        }
    }

    @Test void concurrentOwnerRescheduleKeepsItsNewDateWhenDeferralWaits() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID id=f.scheduled(NOW.minusSeconds(1));
            Instant future=Instant.parse("2026-12-02T16:00:00Z");
            var updated=new CountDownLatch(1);
            var release=new CountDownLatch(1);
            var started=new CountDownLatch(1);
            var owner=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.reschedule(f.actor,id,future);
                updated.countDown(); await(release);
                return receipt;
            }));
            try {
                assertThat(updated.await(20,TimeUnit.SECONDS)).isTrue();
                var retry=pool.submit(()->{
                    started.countDown();
                    f.tx.executeWithoutResult(s->f.service.deferAfterFailure(id));
                });
                assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(()->retry.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(owner.get(30,TimeUnit.SECONDS).scheduledFor()).isEqualTo(future);
                retry.get(30,TimeUnit.SECONDS);
                assertThat(f.live(id).getScheduledFor()).isEqualTo(future);
            }finally{release.countDown();}
        }
    }

    @Test void ordinaryFailedDuePostStillGetsBoundedRetry() {
        try(var f=new Fixture()){
            UUID id=f.scheduled(NOW.minusSeconds(1));
            f.tx.executeWithoutResult(s->f.service.deferAfterFailure(id));
            assertThat(f.live(id).getScheduledFor()).isEqualTo(Instant.parse("2026-12-01T10:15:00.123457Z"));
            assertThat(f.tx.<Boolean>execute(s->f.service.publishDueOne(id))).isFalse();
        }
    }

    @Test void ordinaryPublishNowEventTimestampMatchesCommittedReceipt() {
        try(var f=new Fixture()){
            UUID id=f.scheduled(NOW.plusSeconds(3600));
            var receipt=f.tx.execute(s->f.service.publishNow(f.actor,id));
            assertThat(receipt.createdAt()).isEqualTo(f.live(id).getCreatedAt());
            var event=org.mockito.ArgumentCaptor.forClass(PostCreated.class);
            verify(f.events).publish(event.capture());
            assertThat(event.getValue().createdAt()).isEqualTo(receipt.createdAt());
        }
    }

    @Test void ordinaryDuePublicationEventTimestampMatchesCommittedPost() {
        try(var f=new Fixture()){
            UUID id=f.scheduled(NOW.minusSeconds(1));
            assertThat(f.tx.<Boolean>execute(s->f.service.publishDueOne(id))).isTrue();
            var event=org.mockito.ArgumentCaptor.forClass(PostCreated.class);
            verify(f.events).publish(event.capture());
            assertThat(event.getValue().createdAt()).isEqualTo(f.live(id).getCreatedAt());
            assertThat(f.tx.<Boolean>execute(s->f.service.publishDueOne(id))).isFalse();
            verify(f.events,times(1)).publish(any(PostCreated.class));
        }
    }

    @Test void ordinaryFuturePostNotDueAndOwnerCanCancel() {
        try(var f=new Fixture()){
            UUID id=f.scheduled(NOW.plusSeconds(3600));
            assertThat(f.tx.<Boolean>execute(s->f.service.publishDueOne(id))).isFalse();
            f.tx.executeWithoutResult(s->f.service.cancelScheduled(f.actor,id));
            assertThat(f.tx.<Boolean>execute(s->f.service.publishDueOne(id))).isFalse();
            verify(f.events,never()).publish(any(PostCreated.class));
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20,TimeUnit.SECONDS)) throw new AssertionError("fixture timed out");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt(); throw new AssertionError(e);
        }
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
            service = new PostService(posts,entities,mock(CustomAudienceMemberRepository.class),mock(PostMediaRepository.class),
                    extractor,mock(PrivacyDecisionService.class),new VisibilityEvaluator(),mock(PostVisibility.class),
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

        UUID scheduled(Instant when) {
            UUID id=post();
            jdbc.update("UPDATE posts_post SET state='SCHEDULED', scheduled_for=? WHERE id=?",
                    java.sql.Timestamp.from(when),id);
            return id;
        }

        PostEntity live(UUID id) {
            return tx.execute(s -> posts.findLive(id).orElseThrow());
        }

        @Override public void close() {
            ids.forEach(id -> jdbc.update("DELETE FROM posts_post WHERE id=? AND author_id=?",id,owner));
            emf.close();
        }
    }
}
