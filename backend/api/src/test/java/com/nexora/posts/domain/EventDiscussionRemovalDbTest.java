package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.events.api.EventDiscussionStanding;
import com.nexora.events.api.EventHosts;
import com.nexora.events.domain.*;
import com.nexora.events.infrastructure.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.profiles.api.ProfileSummaries;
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
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Actual scoped event/author post removal races; synthetic host/cohost and transactional outbox. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EventDiscussionRemovalDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void twoHostRemovalsCommitOnlyOneDeleteAndOutbox() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID id=f.post();
            orderedRemoval(f,pool,id,()->f.discussion.remove(f.host,f.event,id),
                    ()->f.discussion.remove(f.host,f.event,id), f.host.userId());
        }
    }

    @Test void authorFirstThenHostCannotDeleteAgain() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID id=f.post();
            orderedRemoval(f,pool,id,()->f.service.delete(f.actor,id),
                    ()->f.discussion.remove(f.host,f.event,id),f.actor.userId());
        }
    }

    @Test void hostFirstThenAuthorCannotDeleteAgain() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID id=f.post();
            orderedRemoval(f,pool,id,()->f.discussion.remove(f.host,f.event,id),
                    ()->f.service.delete(f.actor,id),f.host.userId());
        }
    }

    @Test void staleCohostStandingAfterPostWaitCannotRemove() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID id=f.post();
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var seen=new CountDownLatch(1);
            when(f.visibility.eventStanding(f.event,f.cohost)).thenAnswer(call->{
                var standing=f.eventGate.standing(f.event,f.cohost);
                seen.countDown();return standing;
            });
            var first=pool.submit(()->f.tx.executeWithoutResult(s->{
                f.posts.findOwnedLiveForUpdate(id,f.owner).orElseThrow();held.countDown();await(release);
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->f.tx.executeWithoutResult(s->f.discussion.remove(f.cohost,f.event,id)));
                assertThat(seen.await(20,TimeUnit.SECONDS)).isTrue();
                f.tx.execute(s->f.eventService.removeCohost(f.host,f.event,f.cohost.userId()));
                assertThatThrownBy(()->second.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                first.get(30,TimeUnit.SECONDS);
                try{second.get(30,TimeUnit.SECONDS);}catch(ExecutionException refused){/* inspect exact receipt below */}
                assertThat(f.isLive(id)).isTrue();
                assertThat(f.deletedEvents(id)).isZero();
                reject(second,ErrorCode.FORBIDDEN);
                verifyNoInteractions(f.media);
            }finally{release.countDown();}
        }
    }

    @Test void wrongEventAndNonManagerCannotRemoveAndAuthorizedCohostCan(){
        try(var f=new Fixture()){
            UUID wrong=f.post(f.otherEvent);
            UUID id=f.post();
            assertThatThrownBy(()->f.tx.executeWithoutResult(s->f.discussion.remove(f.host,f.event,wrong)))
                    .isInstanceOfSatisfying(NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
            assertThatThrownBy(()->f.tx.executeWithoutResult(s->f.discussion.remove(f.actor,f.event,id)))
                    .isInstanceOfSatisfying(NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.FORBIDDEN));
            assertThat(f.isLive(wrong)).isTrue();assertThat(f.isLive(id)).isTrue();
            assertThat(f.deletedEvents(wrong)).isZero();assertThat(f.deletedEvents(id)).isZero();
            f.tx.executeWithoutResult(s->f.discussion.remove(f.cohost,f.event,id));
            assertThat(f.isLive(id)).isFalse();
            assertThat(f.deletedEvents(id)).isOne();
            assertThat(f.deletedBy(id)).isEqualTo(f.cohost.userId().toString());
            verify(f.media).detachAll(MediaAccess.AttachmentTarget.POST,id);
            verifyNoMoreInteractions(f.media);
        }
    }

    private static void orderedRemoval(Fixture f,ExecutorService pool,UUID id,Runnable a,Runnable b,UUID deletedBy) throws Exception{
        var held=new CountDownLatch(1);var release=new CountDownLatch(1);
        var first=pool.submit(()->f.tx.executeWithoutResult(s->{a.run();held.countDown();await(release);}));
        try{
            assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
            var second=pool.submit(()->f.tx.executeWithoutResult(s->b.run()));
            boolean waited=false;
            try{second.get(500,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){waited=true;}
            release.countDown();
            first.get(30,TimeUnit.SECONDS);
            try{second.get(30,TimeUnit.SECONDS);}catch(ExecutionException refused){/* inspect exact receipt below */}
            assertThat(f.isLive(id)).isFalse();assertThat(f.deletedEvents(id)).isOne();
            reject(second,ErrorCode.POST_NOT_FOUND);
            assertThat(waited).isTrue();
            assertThat(f.deletedBy(id)).isEqualTo(deletedBy.toString());
            verify(f.media).detachAll(MediaAccess.AttachmentTarget.POST,id);
            verifyNoMoreInteractions(f.media);
        }finally{release.countDown();}
    }
    private static void reject(Future<?> future,ErrorCode code){
        assertThatThrownBy(()->future.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                        NexoraException.class,n->assertThat(n.code()).isEqualTo(code)));
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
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
        final DomainEventPublisher events;
        final EventDiscussionService discussion;
        final EventService eventService;
        final EventDiscussionGate eventGate;
        final PostVisibility visibility=mock(PostVisibility.class);
        final NexoraPrincipal host=principal(UUID.randomUUID()),cohost=principal(UUID.randomUUID());
        final UUID event=UUID.randomUUID(),otherEvent=UUID.randomUUID();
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
            var cfg = new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class)
                    .addAnnotatedClass(EventEntity.class).addAnnotatedClass(EventAttendeeEntity.class)
                    .addAnnotatedClass(EventInviteEntity.class).addAnnotatedClass(EventCohostEntity.class)
                    .addAnnotatedClass(OutboxEvent.class);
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
            events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            var eventRows=factory.getRepository(EventRepository.class);
            var attendees=factory.getRepository(EventAttendeeRepository.class);
            var invites=factory.getRepository(EventInviteRepository.class);
            var cohosts=factory.getRepository(EventCohostRepository.class);
            var privacy=mock(PrivacyDecisionService.class);
            when(privacy.canViewContent(any(),any(),any(),anyBoolean(),any(),eq(ErrorCode.EVENT_NOT_FOUND)))
                    .thenReturn(PrivacyDecision.allow());
            var communities=mock(CommunityAccess.class);
            var gate=new EventGate(privacy,mock(AccountDirectory.class),communities,invites,cohosts);
            eventGate=new EventDiscussionGate(eventRows,gate,invites,attendees);
            when(visibility.eventStanding(any(),any())).thenAnswer(call->
                    eventGate.standing(call.getArgument(0),call.getArgument(1)));
            eventService=new EventService(eventRows,attendees,invites,cohosts,mock(EventReminderRepository.class),
                    gate,new EventProjector(cohosts,attendees,invites,mock(ProfileSummaries.class)),communities,privacy,
                    mock(MediaAccess.class),mock(RateLimiter.class),mock(DomainEventPublisher.class),
                    new SignedCursor(props,clock),props,clock,new EventMutationStore(emf));
            service = new PostService(posts,entities,mock(CustomAudienceMemberRepository.class),mock(PostMediaRepository.class),
                    extractor,mock(PrivacyDecisionService.class),new VisibilityEvaluator(),visibility,
                    accounts,mock(ViewerReactions.class),media,mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class),mock(PollService.class),mock(RateLimiter.class),events,
                    mock(CommunityAccess.class),mock(PageAccess.class),clock,props,limits,mock(HashtagStore.class),
                    mock(SocialGraph.class),new SignedCursor(props,clock),new PostSchedulingProperties(true,null,null,0,0,null),
                    linkGuard,mock(ObjectProvider.class),mock(LinkPreviewStore.class),mock(LinkPreviewEnqueuer.class));
            discussion=new EventDiscussionService(service,posts,factory.getRepository(EventDiscussionRepository.class),
                    visibility,new SignedCursor(props,clock),media,events,mock(RateLimiter.class),clock,mock(EventHosts.class));
            for(UUID id:List.of(event,otherEvent)){
                jdbc.update("INSERT INTO events_event(id,host_id,title,visibility,starts_at) VALUES (?,?,'Synthetic event','PUBLIC',?)",
                        id,host.userId(),java.sql.Timestamp.from(NOW.plusSeconds(3600)));
            }
            jdbc.update("INSERT INTO events_cohost(event_id,user_id) VALUES (?,?)",event,cohost.userId());
        }

        UUID post() { return post(event); }
        UUID post(UUID targetEvent) {
            UUID id = UUID.randomUUID();
            ids.add(id);
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,event_id,kind,body,audience,state,created_at,updated_at)
                    VALUES (?,?,?,'TEXT','Origin fixture','PUBLIC','PUBLISHED',?,?)
                    """, id, owner, targetEvent, java.sql.Timestamp.from(NOW.minusSeconds(60)),
                    java.sql.Timestamp.from(NOW.minusSeconds(60)));
            return id;
        }

        int deletedEvents(UUID id){
            return jdbc.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE event_type='posts.PostDeleted' AND payload->>'postId'=?",
                    Integer.class,id.toString());
        }
        String deletedBy(UUID id){
            return jdbc.queryForObject("SELECT payload->>'deletedBy' FROM platform_outbox_event WHERE event_type='posts.PostDeleted' AND payload->>'postId'=?",
                    String.class,id.toString());
        }
        boolean isLive(UUID id){
            return Boolean.TRUE.equals(tx.execute(s->posts.findLive(id).isPresent()));
        }
        PostEntity live(UUID id) {
            return tx.execute(s -> posts.findLive(id).orElseThrow());
        }

        @Override public void close() {
            ids.forEach(id -> {
                jdbc.update("DELETE FROM platform_outbox_event WHERE event_type='posts.PostDeleted' AND payload->>'postId'=?",id.toString());
                jdbc.update("DELETE FROM posts_post WHERE id=? AND author_id=?",id,owner);
            });
            jdbc.update("DELETE FROM events_event WHERE id IN (?,?)",event,otherEvent);
            emf.close();
        }
    }
}
