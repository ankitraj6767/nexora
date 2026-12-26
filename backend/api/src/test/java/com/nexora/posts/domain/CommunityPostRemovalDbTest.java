package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.communities.api.CommunityModerationRecorder;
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
import com.nexora.posts.api.CommunityRemovalReason;
import com.nexora.posts.api.PostEvents;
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
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Disposable rows only, actual owner/community lock and mocked side-effect ports. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityPostRemovalDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00Z");

    @Test
    void simultaneousModeratorsKeepFirstCommittedReasonAndOneEventCountLog() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID id = f.post();
            var receipts = ordered(pool, f,
                    () -> f.remove(f.first,id,CommunityRemovalReason.SPAM),
                    () -> f.remove(f.second,id,CommunityRemovalReason.HARASSMENT));
            assertThat(receipts).containsExactly(true,false);
            var current = f.live(id);
            assertThat(current.getCommunityRemovalReason()).isEqualTo(CommunityRemovalReason.SPAM);
            assertThat(current.getCommunityRemovedAt()).isEqualTo(NOW);
            assertThat(current.getArchivedAt()).isEqualTo(NOW);
            verify(f.events).publish(isA(PostEvents.PostRemovedByCommunity.class));
            verify(f.communities).adjustPostCount(f.community,-1);
            verify(f.log).recordPostAction(f.community,f.first.userId(),
                    CommunityModerationRecorder.PostAction.POST_REMOVED,id,"SPAM");
            verifyNoMoreInteractions(f.events,f.log);
        }
    }

    @Test
    void ownerArchiveAndModeratorRemovalObserveCommittedStateInBothOrders() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID archived = f.post();
            orderedRefusal(pool,f,
                    () -> f.ownerService.archive(f.author,archived),
                    () -> f.remove(f.first,archived,CommunityRemovalReason.SPAM), ErrorCode.POST_NOT_FOUND);
            var current = f.live(archived);
            assertThat(current.isArchived()).isTrue();
            assertThat(current.isRemovedByCommunity()).isFalse();
            verify(f.events).publish(isA(PostEvents.PostArchived.class));
            verifyNoMoreInteractions(f.events,f.log);
            verify(f.communities,never()).adjustPostCount(any(), anyInt());

            clearInvocations(f.events,f.communities,f.log);
            UUID removed = f.post();
            orderedRefusal(pool,f,
                    () -> f.remove(f.first,removed,CommunityRemovalReason.SPAM),
                    () -> f.ownerService.unarchive(f.author,removed), ErrorCode.CONFLICT);
            var persisted = f.live(removed);
            assertThat(persisted.isArchived()).isTrue();
            assertThat(persisted.getCommunityRemovalReason()).isEqualTo(CommunityRemovalReason.SPAM);
            verify(f.events).publish(isA(PostEvents.PostRemovedByCommunity.class));
            verify(f.communities).adjustPostCount(f.community,-1);
            verify(f.log).recordPostAction(f.community,f.first.userId(),
                    CommunityModerationRecorder.PostAction.POST_REMOVED,removed,"SPAM");
            verifyNoMoreInteractions(f.events,f.log);
        }
    }

    private static <T> List<T> ordered(ExecutorService pool,Fixture f,Supplier<T> first,Supplier<T> second)
            throws Exception {
        return orderedFuture(pool,f,first,second,(a,b)-> List.of(a.get(30,TimeUnit.SECONDS),
                b.get(30,TimeUnit.SECONDS)));
    }

    private static void orderedRefusal(ExecutorService pool,Fixture f,Supplier<?> first,Supplier<?> second,
                                       ErrorCode expected) throws Exception {
        orderedFuture(pool,f,first,second,(a,b)-> {
            a.get(30,TimeUnit.SECONDS);
            assertThatThrownBy(() -> b.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                    ExecutionException.class,e-> assertThat(e.getCause()).isInstanceOfSatisfying(
                            NexoraException.class, error->assertThat(error.code()).isEqualTo(expected)));
            return null;
        });
    }

    @FunctionalInterface
    private interface Finish<A,B,R> {
        R finish(Future<A> first, Future<B> second) throws Exception;
    }

    private static <A,B,R> R orderedFuture(ExecutorService pool,Fixture f,Supplier<A> aa,Supplier<B> bb,
                                           Finish<A,B,R> finish) throws Exception {
        var wrote = new CountDownLatch(1);
        var started = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var first = pool.submit(() -> f.tx.execute(s-> {
            A receipt=aa.get();wrote.countDown();await(release);return receipt;
        }));
        try {
            assertThat(wrote.await(20,TimeUnit.SECONDS)).isTrue();
            var second=pool.submit(()-> {started.countDown();return f.tx.execute(s->bb.get());});
            assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
            assertThatThrownBy(()->second.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            release.countDown();
            return finish.finish(first,second);
        } finally {
            release.countDown();
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20,TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch(InterruptedException e) {Thread.currentThread().interrupt();throw new AssertionError(e);}
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID community=UUID.randomUUID(),owner=UUID.randomUUID();
        final NexoraPrincipal author=principal(owner),first=principal(UUID.randomUUID()),second=principal(UUID.randomUUID());
        final CommunityAccess communities=mock(CommunityAccess.class);
        final CommunityModerationRecorder log=mock(CommunityModerationRecorder.class);
        final DomainEventPublisher events=mock(DomainEventPublisher.class);
        final PostRepository posts;
        final PostService ownerService;
        final CommunityPostRemovalService removal;
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final List<UUID> ids=new ArrayList<>();

        @SuppressWarnings("unchecked")
        Fixture() {
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            posts=factory.getRepository(PostRepository.class);
            var entities=factory.getRepository(PostEntityRefRepository.class);
            var props=PropertiesFixture.defaults();
            var limits=mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var accounts=mock(AccountDirectory.class);
            when(accounts.findById(owner)).thenReturn(Optional.of(new AccountDirectory.Account(owner,"fixture","Fixture",
                    NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                    "en","UTC","ROW",null,false,false)));
            for (var moderator:List.of(first,second)) {
                when(communities.canReadContent(community,moderator.userId())).thenReturn(true);
                when(communities.roleOf(community,moderator.userId())).thenReturn(Optional.of(CommunityRole.MODERATOR));
            }
            when(communities.roleOf(community,owner)).thenReturn(Optional.of(CommunityRole.MEMBER));
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            var graph=mock(SocialGraph.class);
            removal=new CommunityPostRemovalService(posts,communities,log,graph,events,clock);
            ownerService=new PostService(posts,entities,mock(CustomAudienceMemberRepository.class),mock(PostMediaRepository.class),
                    mock(PostEntityExtractor.class),mock(PrivacyDecisionService.class),new VisibilityEvaluator(),mock(PostVisibility.class),
                    accounts,mock(ViewerReactions.class),mock(MediaAccess.class),mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class),mock(PollService.class),mock(RateLimiter.class),events,communities,
                    mock(PageAccess.class),clock,props,limits,mock(HashtagStore.class),graph,new SignedCursor(props,clock),
                    new PostSchedulingProperties(true,null,null,0,0,null),mock(LinkGuard.class),mock(ObjectProvider.class),
                    mock(LinkPreviewStore.class),mock(LinkPreviewEnqueuer.class));
        }

        UUID post() {
            UUID id=UUID.randomUUID();ids.add(id);
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,community_id,kind,body,audience,state,created_at,updated_at)
                    VALUES (?,?,?,'TEXT','Synthetic moderation fixture','PUBLIC','PUBLISHED',?,?)
                    """,id,owner,community,java.sql.Timestamp.from(NOW.minusSeconds(60)),
                    java.sql.Timestamp.from(NOW.minusSeconds(60)));
            return id;
        }

        boolean remove(NexoraPrincipal moderator,UUID id,CommunityRemovalReason reason) {
            return removal.remove(moderator,community,id,reason,null);
        }

        PostEntity live(UUID id) {return tx.execute(s->posts.findLive(id).orElseThrow());}

        @Override public void close(){
            ids.forEach(id->jdbc.update("DELETE FROM posts_post WHERE id=? AND author_id=?",id,owner));
            emf.close();
        }
    }
}
