package com.nexora.events.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.events.api.EventView;
import com.nexora.events.api.EventVisibility;
import com.nexora.events.api.RsvpStatus;
import com.nexora.events.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.profiles.api.ProfileSummaries;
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
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual cohost edge receipts, cap and current attendee/host eligibility under concurrent writes. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EventCohostWriteDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void simultaneousSameTargetGrantIsOneRoleAndTwoCommittedReceipts() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.attending(f.first);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.addCohost(f.viewer,f.event,f.first.userId());
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.add(f.viewer,f.first.userId()));
                assertThatThrownBy(()->b.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(a.get(30,TimeUnit.SECONDS).cohostIds()).containsExactly(f.first.userId());
                assertThat(b.get(30,TimeUnit.SECONDS).cohostIds()).containsExactly(f.first.userId());
                assertThat(f.count()).isOne();
            }finally{release.countDown();}
        }
    }

    @Test void concurrentDistinctGrantsAtLastSlotCannotGoBeyondCap() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            for(int i=0;i<EventService.MAX_COHOSTS-1;i++)f.seedCohost(UUID.randomUUID());
            f.attending(f.first);f.attending(f.second);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.addCohost(f.viewer,f.event,f.first.userId());
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.add(f.viewer,f.second.userId()));
                boolean waited=false;
                try{b.get(500,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){waited=true;}
                release.countDown();
                assertThat(a.get(30,TimeUnit.SECONDS).cohostIds()).contains(f.first.userId());
                try{b.get(30,TimeUnit.SECONDS);}catch(ExecutionException refused){/* inspect receipt */}
                assertThat(f.count()).isEqualTo(EventService.MAX_COHOSTS);
                assertThat(waited).isTrue();
                reject(b,ErrorCode.CONFLICT);
                assertThat(f.has(f.first.userId())).isTrue();
                assertThat(f.has(f.second.userId())).isFalse();
            }finally{release.countDown();}
        }
    }

    @Test void simultaneousHostAndSelfRemovalIsOneDesiredStateAndFreshReceipts() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.attending(f.first);f.add(f.viewer,f.first.userId());
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.removeCohost(f.viewer,f.event,f.first.userId());
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.remove(f.first,f.first.userId()));
                assertThatThrownBy(()->b.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(a.get(30,TimeUnit.SECONDS).cohostIds()).doesNotContain(f.first.userId());
                var receipt=b.get(30,TimeUnit.SECONDS);
                assertThat(receipt.cohostIds()).doesNotContain(f.first.userId());
                assertThat(receipt.canManage()).isFalse();
                assertThat(f.count()).isZero();
            }finally{release.countDown();}
        }
    }

    @Test void attendeeChangeWinningEventRowBeforeGrantRefusesCurrentNonAttendee() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.attending(f.first);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.rsvp(f.first,f.event,RsvpStatus.NOT_GOING);
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.add(f.viewer,f.first.userId()));
                boolean waited=false;
                try{b.get(500,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){waited=true;}
                release.countDown();
                assertThat(a.get(30,TimeUnit.SECONDS).viewerRsvp()).isEqualTo(RsvpStatus.NOT_GOING);
                try{b.get(30,TimeUnit.SECONDS);}catch(ExecutionException refused){/* inspect receipt */}
                assertThat(f.count()).isZero();
                assertThat(waited).isTrue();
                reject(b,ErrorCode.VALIDATION_FAILED);
            }finally{release.countDown();}
        }
    }

    @Test void hostOnlyGrantAndSelfStepdownAbsentRemainExistingPolicy(){
        try(var f=new Fixture()){
            f.attending(f.first);
            assertThatThrownBy(()->f.add(f.second,f.first.userId())).isInstanceOfSatisfying(NexoraException.class,
                    n->assertThat(n.code()).isEqualTo(ErrorCode.FORBIDDEN));
            assertThatThrownBy(()->f.add(f.viewer,f.second.userId())).isInstanceOfSatisfying(NexoraException.class,
                    n->assertThat(n.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThat(f.remove(f.second,f.second.userId()).canManage()).isFalse();
            f.add(f.viewer,f.first.userId());
            assertThatThrownBy(()->f.remove(f.second,f.first.userId())).isInstanceOfSatisfying(NexoraException.class,
                    n->assertThat(n.code()).isEqualTo(ErrorCode.FORBIDDEN));
            assertThat(f.has(f.first.userId())).isTrue();
            assertThat(f.remove(f.first,f.first.userId()).canManage()).isFalse();
            assertThat(f.count()).isZero();
        }
    }

    private static void await(CountDownLatch gate){
        try{if(!gate.await(25,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }
    private static void reject(Future<?> future,ErrorCode code){
        assertThatThrownBy(()->future.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                        NexoraException.class,n->assertThat(n.code()).isEqualTo(code)));
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final EventService service;
        final SignedCursor signer;
        final NexoraPrincipal viewer = principal(UUID.randomUUID());
        final UUID otherHost = UUID.randomUUID(), blockedHost = UUID.randomUUID();
        final UUID event;
        final NexoraPrincipal first=principal(UUID.randomUUID()),second=principal(UUID.randomUUID());
        final List<UUID> ids = new ArrayList<>();

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(EventEntity.class)
                    .addAnnotatedClass(EventAttendeeEntity.class).addAnnotatedClass(EventInviteEntity.class)
                    .addAnnotatedClass(EventCohostEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var events = factory.getRepository(EventRepository.class);
            var attendees = factory.getRepository(EventAttendeeRepository.class);
            var invites = factory.getRepository(EventInviteRepository.class);
            var cohosts = factory.getRepository(EventCohostRepository.class);
            var privacy = mock(PrivacyDecisionService.class);
            when(privacy.canViewContentBatch(any(), any(), eq(ErrorCode.EVENT_NOT_FOUND))).thenAnswer(call -> {
                Map<UUID, Audience> audiences = call.getArgument(1);
                Map<UUID, PrivacyDecision> decisions = new HashMap<>();
                audiences.forEach((id, audience) -> decisions.put(id, decision(id, audience == Audience.PUBLIC)));
                return decisions;
            });
            when(privacy.canViewContent(any(), any(), any(), eq(ErrorCode.EVENT_NOT_FOUND))).thenAnswer(call ->
                    decision(call.getArgument(1), call.getArgument(2) == Audience.PUBLIC));
            when(privacy.canViewContent(any(), any(), any(), anyBoolean(), any(), eq(ErrorCode.EVENT_NOT_FOUND)))
                    .thenAnswer(call -> decision(call.getArgument(1), call.getArgument(2)==Audience.PUBLIC || Boolean.TRUE.equals(call.getArgument(3))));
            var communities = mock(CommunityAccess.class);
            var gate = new EventGate(privacy, mock(AccountDirectory.class), communities, invites, cohosts);
            var projector = new EventProjector(cohosts, attendees, invites, mock(ProfileSummaries.class));
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            signer = new SignedCursor(PropertiesFixture.defaults(), clock);
            service = new EventService(events, attendees, invites, cohosts, mock(EventReminderRepository.class),
                    gate, projector, communities, privacy, mock(MediaAccess.class), mock(RateLimiter.class),
                    mock(DomainEventPublisher.class), signer, PropertiesFixture.defaults(), clock, new EventMutationStore(emf));
            event=event(viewer.userId(),NOW.plusSeconds(3600),EventVisibility.PUBLIC);
        }

        PrivacyDecision decision(UUID host, boolean visible) {
            return !host.equals(blockedHost) && visible ? PrivacyDecision.allow()
                    : PrivacyDecision.denyNotFound(ErrorCode.EVENT_NOT_FOUND, PrivacyDecision.Rule.AUDIENCE, "withheld");
        }

        UUID event(UUID host, Instant at, EventVisibility visibility) {
            UUID id = UUID.randomUUID(); event(id,host,at,visibility); return id;
        }

        void event(UUID id, UUID host, Instant at, EventVisibility visibility) {
            ids.add(id);
            jdbc.update("INSERT INTO events_event(id,host_id,title,visibility,starts_at) VALUES (?,?, 'Synthetic event',?,?)",
                    id,host,visibility.name(),java.sql.Timestamp.from(at));
        }

        void rsvp(UUID event, UUID actor, RsvpStatus status) {
            jdbc.update("INSERT INTO events_attendee(event_id,user_id,status) VALUES (?,?,?)", event,actor,status.name());
        }

        void rsvpChange(UUID event, RsvpStatus status) {
            jdbc.update("UPDATE events_attendee SET status=? WHERE event_id=? AND user_id=?",
                    status.name(),event,viewer.userId());
        }

        void invite(UUID event, UUID actor, UUID host) {
            jdbc.update("INSERT INTO events_invite(event_id,invitee_id,inviter_id) VALUES (?,?,?)", event,actor,host);
        }

        void attending(NexoraPrincipal actor){
            rsvp(event,actor.userId(),RsvpStatus.GOING);
            jdbc.update("UPDATE events_event SET going_count=going_count+1 WHERE id=?",event);
        }
        void seedCohost(UUID actor){
            jdbc.update("INSERT INTO events_cohost(event_id,user_id) VALUES (?,?)",event,actor);
        }
        int count(){
            return jdbc.queryForObject("SELECT count(*) FROM events_cohost WHERE event_id=?",Integer.class,event);
        }
        boolean has(UUID actor){
            return jdbc.queryForObject("SELECT count(*)>0 FROM events_cohost WHERE event_id=? AND user_id=?",Boolean.class,event,actor);
        }
        EventView add(NexoraPrincipal actor,UUID user){return tx.execute(s->service.addCohost(actor,event,user));}
        EventView remove(NexoraPrincipal actor,UUID user){return tx.execute(s->service.removeCohost(actor,event,user));}
        @Override public void close(){
            jdbc.batchUpdate("DELETE FROM events_event WHERE id=?",ids.stream().map(id->new Object[]{id}).toList());
            emf.close();
        }
    }
}
