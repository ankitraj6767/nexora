package com.nexora.events.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.events.api.EventView;
import com.nexora.events.api.EventState;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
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

/** Actual event manager lifecycle concurrency: current title/description/state/attendance and outbox. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EventManagerWriteDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void simultaneousSparseEditsDoNotOverwriteEachOthersFields() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.seedCohost(f.first.userId());
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.update(f.viewer,f.event,patch("New title",null,null));
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.update(f.first,patch(null,"New description",null)));
                boolean waited=false;try{b.get(500,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){waited=true;}
                release.countDown();
                assertThat(a.get(30,TimeUnit.SECONDS).title()).isEqualTo("New title");
                assertThat(b.get(30,TimeUnit.SECONDS).description()).isEqualTo("New description");
                var fresh=f.read();
                assertThat(fresh.title()).isEqualTo("New title");
                assertThat(fresh.description()).isEqualTo("New description");
                assertThat(waited).isTrue();
                assertThat(f.events("events.EventRescheduled")).isZero();
            }finally{release.countDown();}
        }
    }

    @Test void cancellationFirstRefusesWaitingEditAndDoesNotRestoreScheduledState() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.attending(f.first);f.seedCohost(f.first.userId());f.seedReminder(f.first.userId());
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.cancel(f.viewer,f.event,"Fixture cancellation");
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.update(f.first,patch("Late edit",null,null)));
                boolean waited=false;try{b.get(500,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){waited=true;}
                release.countDown();
                assertThat(a.get(30,TimeUnit.SECONDS).state()).isEqualTo(EventState.CANCELLED);
                try{b.get(30,TimeUnit.SECONDS);}catch(ExecutionException refused){/* inspect exact refusal */}
                var fresh=f.read();
                assertThat(fresh.state()).isEqualTo(EventState.CANCELLED);
                assertThat(fresh.title()).isEqualTo("Synthetic event");
                assertThat(fresh.cancelReason()).isEqualTo("Fixture cancellation");
                assertThat(f.unsent()).isZero();
                assertThat(f.events("events.EventCancelled")).isOne();
                reject(b,ErrorCode.VALIDATION_FAILED);assertThat(waited).isTrue();
            }finally{release.countDown();}
        }
    }

    @Test void duplicateCancellationRetainsFirstReasonAndOnlyOneOutboxEvent() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.seedCohost(f.first.userId());
            assertThat(f.read().state()).isEqualTo(EventState.SCHEDULED);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.cancel(f.viewer,f.event,"First reason");
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.cancel(f.first,"Second reason"));
                boolean waited=false;try{b.get(500,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){waited=true;}
                release.countDown();
                assertThat(a.get(30,TimeUnit.SECONDS).cancelReason()).isEqualTo("First reason");
                var receipt=b.get(30,TimeUnit.SECONDS);
                assertThat(f.events("events.EventCancelled")).isOne();
                assertThat(receipt.cancelReason()).isEqualTo("First reason");
                assertThat(f.read().cancelReason()).isEqualTo("First reason");
                assertThat(waited).isTrue();
            }finally{release.countDown();}
        }
    }

    @Test void formerCohostCannotEditAfterRevocationWinningEventRow() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.seedCohost(f.first.userId());
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.removeCohost(f.viewer,f.event,f.first.userId());
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.update(f.first,patch("Forbidden edit",null,null)));
                boolean waited=false;try{b.get(500,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){waited=true;}
                release.countDown();
                assertThat(a.get(30,TimeUnit.SECONDS).cohostIds()).doesNotContain(f.first.userId());
                try{b.get(30,TimeUnit.SECONDS);}catch(ExecutionException refused){/* inspect exact refusal */}
                assertThat(f.read().title()).isEqualTo("Synthetic event");
                assertThat(waited).isTrue();
                reject(b,ErrorCode.FORBIDDEN);
            }finally{release.countDown();}
        }
    }

    @Test void currentRsvpCounterSurvivesWaitingManagerEdit() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.rsvp(f.first,f.event,RsvpStatus.GOING);
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.update(f.viewer,patch("After RSVP",null,null)));
                assertThatThrownBy(()->b.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(a.get(30,TimeUnit.SECONDS).goingCount()).isOne();
                assertThat(b.get(30,TimeUnit.SECONDS).title()).isEqualTo("After RSVP");
                var fresh=f.read();
                assertThat(fresh.goingCount()).isOne();
                assertThat(fresh.title()).isEqualTo("After RSVP");
                assertThat(f.unsent()).isPositive();
            }finally{release.countDown();}
        }
    }

    @Test void ordinaryCurrentManagerRescheduleKeepsExactReminderAndSingleOutbox(){
        try(var f=new Fixture()){
            f.attending(f.first);f.seedCohost(f.first.userId());f.seedReminder(f.first.userId());
            Instant next=NOW.plusSeconds(72*3600);
            var receipt=f.update(f.first,patch(null,null,next));
            assertThat(receipt.startsAt()).isEqualTo(next);
            assertThat(f.read().startsAt()).isEqualTo(next);
            assertThat(f.events("events.EventRescheduled")).isOne();
            assertThat(f.unsent()).isEqualTo(EventReminderEntity.ALLOWED_LEAD_MINUTES.size());
            assertThatThrownBy(()->f.update(f.second,patch("Not manager",null,null)))
                    .isInstanceOfSatisfying(NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.FORBIDDEN));
        }
    }

    private static EventService.UpdateCommand patch(String title,String description,Instant starts){
        return new EventService.UpdateCommand(title,description,null,null,starts,null,null,false,false,null,null,null,null);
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
                    .addAnnotatedClass(EventCohostEntity.class).addAnnotatedClass(EventReminderEntity.class).addAnnotatedClass(OutboxEvent.class);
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
            service = new EventService(events, attendees, invites, cohosts, factory.getRepository(EventReminderRepository.class),
                    gate, projector, communities, privacy, mock(MediaAccess.class), mock(RateLimiter.class),
                    new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),new PlatformConfiguration().nexoraObjectMapper(),clock), signer, PropertiesFixture.defaults(), clock, new EventMutationStore(emf));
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
        EventView update(NexoraPrincipal actor,EventService.UpdateCommand command){return tx.execute(s->service.update(actor,event,command));}
        EventView cancel(NexoraPrincipal actor,String reason){return tx.execute(s->service.cancel(actor,event,reason));}
        EventView read(){return tx.execute(s->service.get(viewer,event));}
        int events(String kind){return jdbc.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE event_type=? AND payload->>'eventRef'=?",
                Integer.class,kind,event.toString());}
        int unsent(){return jdbc.queryForObject("SELECT count(*) FROM events_reminder WHERE event_id=? AND sent_at IS NULL",Integer.class,event);}
        void seedReminder(UUID actor){
            jdbc.update("INSERT INTO events_reminder(id,event_id,user_id,lead_minutes,due_at) VALUES (?,?,?,?,?)",
                    UUID.randomUUID(),event,actor,15,java.sql.Timestamp.from(NOW.plusSeconds(2700)));
        }
        EventView add(NexoraPrincipal actor,UUID user){return tx.execute(s->service.addCohost(actor,event,user));}
        EventView remove(NexoraPrincipal actor,UUID user){return tx.execute(s->service.removeCohost(actor,event,user));}
        @Override public void close(){
            for(UUID id:ids)jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'eventRef'=?",id.toString());
            jdbc.batchUpdate("DELETE FROM events_event WHERE id=?",ids.stream().map(id->new Object[]{id}).toList());
            emf.close();
        }
    }
}
