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

/** Actual ordinary event clock, current locked attendance and effective read-only state. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EventTimeDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void endedEventRefusesNewAnswerBeforeCompletionWorkerRuns() {
        try(var f=new Fixture()){
            f.times(NOW.minusSeconds(3600),NOW.minusSeconds(1));
            assertThatThrownBy(()->f.answer(f.first,RsvpStatus.GOING))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThat(f.attendees()).isZero();
            assertThat(f.ownReminders(f.first.userId())).isZero();
        }
    }
    @Test void endedEventWithNoEndRefusesNewAnswerBeforeWorker() {
        try(var f=new Fixture()){
            f.times(NOW.minusSeconds(1),null);
            assertThatThrownBy(()->f.answer(f.first,RsvpStatus.INTERESTED))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThat(f.attendees()).isZero();
        }
    }
    @Test void endedEventRefusesOrdinaryNewInvitationBeforeWorker() {
        try(var f=new Fixture()){
            f.times(NOW.minusSeconds(3600),NOW.minusSeconds(1));
            assertThatThrownBy(()->f.tx.execute(s->f.service.invite(f.viewer,f.event,List.of(f.first.userId()))))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThat(f.invitationCount()).isZero();
        }
    }
    @Test void endedEventDetailAndOwnListReportCompletedWhileWorkerLagging() {
        try(var f=new Fixture()){
            f.times(NOW.minusSeconds(3600),NOW.minusSeconds(1));
            assertThat(f.read().state()).isEqualTo(EventState.COMPLETED);
            var page=f.tx.execute(s->f.service.mine(f.viewer,10,null));
            assertThat(page.items()).filteredOn(item->item.id().equals(f.event)).singleElement()
                    .satisfies(item->assertThat(item.state()).isEqualTo(EventState.COMPLETED));
            assertThat(f.jdbc.queryForObject("SELECT state FROM events_event WHERE id=?",String.class,f.event)).isEqualTo("SCHEDULED");
        }
    }
    @Test void clockElapsedWhileWaitingForCurrentEventLockRefusesOrdinaryRsvp() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.times(NOW.minusSeconds(3600),NOW.plusSeconds(1));
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var locker=pool.submit(()->f.tx.executeWithoutResult(s->{
                f.jdbc.queryForObject("SELECT id FROM events_event WHERE id=? FOR NO KEY UPDATE",UUID.class,f.event);
                held.countDown();await(release);
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var voter=pool.submit(()->f.answer(f.first,RsvpStatus.GOING));
                assertThatThrownBy(()->voter.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                f.clock.now=NOW.plusSeconds(2);
                release.countDown();locker.get(30,TimeUnit.SECONDS);
                reject(voter,ErrorCode.VALIDATION_FAILED);
                assertThat(f.attendees()).isZero();
            }finally{release.countDown();}
        }
    }

    @Test void ordinaryManagerInvitationWaitsForCurrentEventThenRefusesExpiredTime() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.times(NOW.minusSeconds(3600),NOW.plusSeconds(1));
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var locker=pool.submit(()->f.tx.executeWithoutResult(s->{
                f.jdbc.queryForObject("SELECT id FROM events_event WHERE id=? FOR NO KEY UPDATE",UUID.class,f.event);
                held.countDown();await(release);
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var inviter=pool.submit(()->f.tx.execute(s->f.service.invite(f.viewer,f.event,List.of(f.first.userId()))));
                assertThatThrownBy(()->inviter.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                f.clock.now=NOW.plusSeconds(2);
                release.countDown();locker.get(30,TimeUnit.SECONDS);
                reject(inviter,ErrorCode.VALIDATION_FAILED);
                assertThat(f.invitationCount()).isZero();
            }finally{release.countDown();}
        }
    }

    @Test void ongoingEventWithExplicitEndStillAcceptsAnswerAndInvite() {
        try(var f=new Fixture()){
            f.times(NOW.minusSeconds(3600),NOW.plusSeconds(3600));
            assertAnswer(f.answer(f.first,RsvpStatus.GOING),RsvpStatus.GOING,1,0);
            assertThat(f.tx.<List<UUID>>execute(s->f.service.invite(f.viewer,f.event,List.of(f.second.userId()))))
                    .containsExactly(f.second.userId());
            assertThat(f.read().state()).isEqualTo(EventState.SCHEDULED);
        }
    }
    @Test void exactEndBoundaryStillMatchesStrictCompletionWorkerCutoff() {
        try(var f=new Fixture()){
            f.times(NOW.minusSeconds(3600),NOW);
            assertAnswer(f.answer(f.first,RsvpStatus.INTERESTED),RsvpStatus.INTERESTED,0,1);
            assertThat(f.read().state()).isEqualTo(EventState.SCHEDULED);
        }
    }
    @Test void cancelledOldEventPreservesCancelledLabelAndExistingRefusal() {
        try(var f=new Fixture()){
            f.times(NOW.minusSeconds(3600),NOW.minusSeconds(1));
            f.jdbc.update("UPDATE events_event SET state='CANCELLED',cancel_reason='Synthetic cancellation' WHERE id=?",f.event);
            assertThat(f.read().state()).isEqualTo(EventState.CANCELLED);
            assertThatThrownBy(()->f.answer(f.first,RsvpStatus.GOING))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThat(f.attendees()).isZero();
        }
    }

    @Test void sameHostAtDailyCapOnlyOneOrdinaryEventCommits() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            for(int i=0;i<19;i++)f.seedCreated(f.first,NOW);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.create(f.first,f.createCommand("First event"));
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.create(f.first,"Second event"));
                try{b.get(3,TimeUnit.SECONDS);}catch(TimeoutException expected){/* wait for serialization */}
                release.countDown();var receipt=a.get(30,TimeUnit.SECONDS);
                assertAnswer(receipt,RsvpStatus.GOING,1,0);
                assertThat(receipt.hostId()).isEqualTo(f.first.userId());
                reject(b,ErrorCode.CONFLICT);
                assertThat(f.created(f.first)).isEqualTo(20);
                assertThat(f.createdAttendance(f.first)).isOne();
            }finally{release.countDown();}
        }
    }

    @Test void dailyCapIsIndependentAndPriorDayDoesNotCount(){
        try(var f=new Fixture()){
            for(int i=0;i<20;i++)f.seedCreated(f.first,NOW);
            f.seedCreated(f.second,NOW.minus(Duration.ofDays(1)).minusSeconds(1));
            assertThatThrownBy(()->f.create(f.first,"Excess event"))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
            var receipt=f.create(f.second,"Independent event");
            assertAnswer(receipt,RsvpStatus.GOING,1,0);
            assertThat(receipt.hostId()).isEqualTo(f.second.userId());
            assertThat(f.created(f.second)).isOne();
        }
    }

    @Test void heldCreationDoesNotBlockIndependentHost() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var a=pool.submit(()->f.tx.execute(s->{
                var receipt=f.service.create(f.first,f.createCommand("First event"));
                held.countDown();await(release);return receipt;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(()->f.create(f.second,"Independent event"));
                assertAnswer(b.get(15,TimeUnit.SECONDS),RsvpStatus.GOING,1,0);
                release.countDown();assertAnswer(a.get(30,TimeUnit.SECONDS),RsvpStatus.GOING,1,0);
                assertThat(f.created(f.first)).isOne();assertThat(f.created(f.second)).isOne();
            }finally{release.countDown();}
        }
    }

    @Test void rolledBackCreationDoesNotConsumeDailyCapOrHostAttendance(){
        try(var f=new Fixture()){
            for(int i=0;i<19;i++)f.seedCreated(f.first,NOW);
            f.tx.executeWithoutResult(s->{
                assertAnswer(f.service.create(f.first,f.createCommand("Rolled back event")),RsvpStatus.GOING,1,0);
                s.setRollbackOnly();
            });
            assertThat(f.created(f.first)).isEqualTo(19);
            assertThat(f.createdAttendance(f.first)).isZero();
            assertAnswer(f.create(f.first,"Committed event"),RsvpStatus.GOING,1,0);
            assertThat(f.created(f.first)).isEqualTo(20);
            assertThat(f.createdAttendance(f.first)).isOne();
        }
    }

    private static void assertAnswer(EventView value,RsvpStatus status,int going,int interested){
        assertThat(value.viewerRsvp()).isEqualTo(status);
        assertThat(value.goingCount()).isEqualTo(going);
        assertThat(value.interestedCount()).isEqualTo(interested);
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

    private static final class MutableClock extends Clock {
        volatile Instant now=NOW;
        @Override public Instant instant(){return now;}
        @Override public ZoneId getZone(){return ZoneOffset.UTC;}
        @Override public Clock withZone(ZoneId zone){return Clock.fixed(now,zone);}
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
        final MutableClock clock=new MutableClock();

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
            when(privacy.canInteract(any(), any(), eq(com.nexora.privacy.api.PrivacySetting.WHO_CAN_INVITE_TO_EVENT),
                    eq(ErrorCode.EVENT_INVITE_NOT_PERMITTED))).thenReturn(PrivacyDecision.allow());
            var communities = mock(CommunityAccess.class);
            var gate = new EventGate(privacy, mock(AccountDirectory.class), communities, invites, cohosts);
            var projector = new EventProjector(cohosts, attendees, invites, mock(ProfileSummaries.class));
            signer = new SignedCursor(PropertiesFixture.defaults(), clock);
            service = new EventService(events, attendees, invites, cohosts, factory.getRepository(EventReminderRepository.class),
                    gate, projector, communities, privacy, mock(MediaAccess.class), mock(RateLimiter.class),
                    new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),new PlatformConfiguration().nexoraObjectMapper(),clock), signer, PropertiesFixture.defaults(), clock, new EventMutationStore(emf));
            event=event(viewer.userId(),NOW.plusSeconds(3600),EventVisibility.PUBLIC);
        }

        void times(Instant starts,Instant ends){
            jdbc.update("UPDATE events_event SET starts_at=?, ends_at=? WHERE id=?",
                    java.sql.Timestamp.from(starts), ends==null?null:java.sql.Timestamp.from(ends),event);
        }
        int invitationCount(){
            return jdbc.queryForObject("SELECT count(*) FROM events_invite WHERE event_id=?",Integer.class,event);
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
        EventView answer(NexoraPrincipal actor,RsvpStatus status){return tx.execute(s->service.rsvp(actor,event,status));}
        int attendees(){return jdbc.queryForObject("SELECT count(*) FROM events_attendee WHERE event_id=?",Integer.class,event);}
        int ownReminders(UUID user){
            return jdbc.queryForObject("SELECT count(*) FROM events_reminder WHERE event_id=? AND user_id=?",
                    Integer.class,event,user);
        }
        int exactReminders(UUID user,Instant start){
            return jdbc.queryForObject("""
                    SELECT count(*) FROM events_reminder WHERE event_id=? AND user_id=?
                     AND due_at=CAST(? AS timestamptz)-make_interval(mins=>lead_minutes)
                    """,Integer.class,event,user,java.sql.Timestamp.from(start));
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
        EventService.CreateCommand createCommand(String title){
            return new EventService.CreateCommand(title,null,EventVisibility.PUBLIC,null,null,
                    NOW.plusSeconds(7200),NOW.plusSeconds(10800),"UTC",false,null,null,null,null);
        }
        EventView create(NexoraPrincipal actor,String title){return tx.execute(s->service.create(actor,createCommand(title)));}
        void seedCreated(NexoraPrincipal actor,Instant createdAt){
            jdbc.update("INSERT INTO events_event(id,host_id,title,visibility,starts_at,created_at) VALUES (?,?, 'Synthetic event','PUBLIC',?,?)",
                    UUID.randomUUID(),actor.userId(),java.sql.Timestamp.from(NOW.plusSeconds(7200)),java.sql.Timestamp.from(createdAt));
        }
        int created(NexoraPrincipal actor){return jdbc.queryForObject("SELECT count(*) FROM events_event WHERE host_id=? AND created_at>=?",Integer.class,
                actor.userId(),java.sql.Timestamp.from(NOW.minus(Duration.ofDays(1))));}
        int createdAttendance(NexoraPrincipal actor){return jdbc.queryForObject("SELECT count(*) FROM events_attendee a JOIN events_event e ON e.id=a.event_id WHERE e.host_id=? AND a.user_id=? AND a.status='GOING'",Integer.class,actor.userId(),actor.userId());}
        @Override public void close(){
            for(UUID id:ids)jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'eventRef'=?",id.toString());
            jdbc.batchUpdate("DELETE FROM events_event WHERE id=?",ids.stream().map(id->new Object[]{id}).toList());
            jdbc.update("DELETE FROM events_event WHERE host_id IN (?,?)", first.userId(),second.userId());
            emf.close();
        }
    }
}
