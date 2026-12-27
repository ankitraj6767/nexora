package com.nexora.events.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.events.api.EventView;
import com.nexora.events.api.EventState;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.persistence.TableEraser;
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

/** Actual attendance recount and own erasure against disposable synthetic event rows. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EventAttendanceErasureDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void concurrentOtherRsvpAndErasurePreserveCurrentAttendanceCount() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.attending(f.first);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.rsvp(f.second,f.event,RsvpStatus.GOING);
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.erase(f.first));
                try{b.get(750,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){/* wait */}
                release.countDown();a.get(30,TimeUnit.SECONDS);
                assertThat(b.get(30,TimeUnit.SECONDS)).isOne();
                assertThat(f.goingRows()).isOne();assertThat(f.goingCount()).isOne();
                assertThat(f.erase(f.first)).isZero();assertThat(f.goingCount()).isOne();
            }finally{release.countDown();}
        }
    }

    @Test void erasureFirstAndSubsequentRsvpPreserveCurrentAttendanceCount() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.attending(f.first);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                int removed=f.erasure.erase(f.first.userId()).rowsRemoved();
                held.countDown();await(release);return removed;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.tx.execute(s->f.service.rsvp(f.second,f.event,RsvpStatus.GOING)));
                try{b.get(750,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){/* wait */}
                release.countDown();assertThat(a.get(30,TimeUnit.SECONDS)).isOne();
                b.get(30,TimeUnit.SECONDS);
                assertThat(f.goingRows()).isOne();assertThat(f.goingCount()).isOne();
            }finally{release.countDown();}
        }
    }

    @Test void disjointOwnErasuresLeaveNoStalePositiveCount() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.attending(f.first);f.attending(f.second);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                int removed=f.erasure.erase(f.first.userId()).rowsRemoved();
                held.countDown();await(release);return removed;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.erase(f.second));
                try{b.get(750,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){/* wait */}
                release.countDown();assertThat(a.get(30,TimeUnit.SECONDS)).isOne();
                assertThat(b.get(30,TimeUnit.SECONDS)).isOne();
                assertThat(f.goingRows()).isZero();assertThat(f.goingCount()).isZero();
            }finally{release.countDown();}
        }
    }

    @Test void ordinaryOwnErasurePreservesOtherAttendanceAndRemovesOwnReminder(){
        try(var f=new Fixture()){
            f.attending(f.first);f.attending(f.second);UUID reminder=f.dueReminder(f.first);
            assertThat(f.erase(f.first)).isEqualTo(2);
            assertThat(f.reminderRows(reminder)).isZero();
            assertThat(f.goingRows()).isOne();assertThat(f.goingCount()).isOne();
            assertThat(f.erase(f.first)).isZero();
            assertThat(f.goingRows()).isOne();assertThat(f.goingCount()).isOne();
        }
    }

    @Test void hostedFutureCancelledPastRetainedAndOtherCohostedEventContinues(){
        try(var f=new Fixture()){
            UUID upcoming=f.event(f.first.userId(),NOW.plusSeconds(7200),EventVisibility.PUBLIC);
            UUID past=f.event(f.first.userId(),NOW.minusSeconds(7200),EventVisibility.PUBLIC);
            f.seedCohost(f.first.userId());f.attending(f.second);
            assertThat(f.erase(f.first)).isOne();
            assertThat(f.state(upcoming)).isEqualTo("CANCELLED");
            assertThat(f.state(past)).isEqualTo("SCHEDULED");
            assertThat(f.state(f.event)).isEqualTo("SCHEDULED");
            assertThat(f.has(f.first.userId())).isFalse();
            assertThat(f.goingRows()).isOne();assertThat(f.goingCount()).isOne();
            assertThat(f.erase(f.first)).isZero();
        }
    }

    @Test void currentHostedEditSurvivesSubsequentErasureCancellation() throws Exception{
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.seedCohost(f.first.userId());f.attending(f.second);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.update(f.first,f.event,
                        new EventService.UpdateCommand("Edited fixture","New detail",null,null,null,null,null,false,false,null,null,null,null));
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.erase(f.viewer));
                try{b.get(750,TimeUnit.MILLISECONDS);}catch(TimeoutException expected){/* wait */}
                release.countDown();a.get(30,TimeUnit.SECONDS);assertThat(b.get(30,TimeUnit.SECONDS)).isZero();
                assertThat(f.state(f.event)).isEqualTo("CANCELLED");
                assertThat(f.jdbc.queryForObject("SELECT title FROM events_event WHERE id=?",String.class,f.event)).isEqualTo("Edited fixture");
                assertThat(f.jdbc.queryForObject("SELECT description FROM events_event WHERE id=?",String.class,f.event)).isEqualTo("New detail");
                assertThat(f.goingRows()).isOne();assertThat(f.goingCount()).isOne();
            }finally{release.countDown();}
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
        final EventsAccountErasure erasure;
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
            var reminders=factory.getRepository(EventReminderRepository.class);
            var publisher=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),new PlatformConfiguration().nexoraObjectMapper(),clock);
            erasure=new EventsAccountErasure(events,attendees,new TableEraser(jdbc),clock);
            service = new EventService(events, attendees, invites, cohosts, reminders,
                    gate, projector, communities, privacy, mock(MediaAccess.class), mock(RateLimiter.class),
                    publisher, signer, PropertiesFixture.defaults(), clock, new EventMutationStore(emf));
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
        int ownDue(){return jdbc.queryForObject("SELECT count(*) FROM events_reminder WHERE event_id=? AND sent_at IS NULL AND due_at<=?",
                Integer.class,event,java.sql.Timestamp.from(NOW));}
        UUID dueReminder(NexoraPrincipal actor){
            UUID id=UUID.randomUUID();
            jdbc.update("INSERT INTO events_reminder(id,event_id,user_id,lead_minutes,due_at) VALUES (?,?,?,?,?)",
                    id,event,actor.userId(),60,java.sql.Timestamp.from(NOW));
            return id;
        }
        int reminderRows(UUID id){
            return jdbc.queryForObject("SELECT count(*) FROM events_reminder WHERE id=? AND event_id=?",Integer.class,id,event);
        }
        Instant dueAt(UUID id){
            return jdbc.queryForObject("SELECT due_at FROM events_reminder WHERE id=? AND event_id=?",
                    (rs,i)->rs.getTimestamp(1).toInstant(),id,event);
        }
        boolean sent(UUID id){
            return jdbc.queryForObject("SELECT sent_at IS NOT NULL FROM events_reminder WHERE id=? AND event_id=?",Boolean.class,id,event);
        }
        int erase(NexoraPrincipal actor){return tx.execute(s->erasure.erase(actor.userId())).rowsRemoved();}
        int goingRows(){return jdbc.queryForObject("SELECT count(*) FROM events_attendee WHERE event_id=? AND status='GOING'",Integer.class,event);}
        String state(UUID id){return jdbc.queryForObject("SELECT state FROM events_event WHERE id=?",String.class,id);}
        int goingCount(){return jdbc.queryForObject("SELECT going_count FROM events_event WHERE id=?",Integer.class,event);}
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
