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

/** Ordinary event receipt consistency under a concurrent committed attendance update. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EventProjectionDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void ordinaryDetailOwnRsvpAndCountsUseConsistentSnapshot() throws Exception { concurrentRead(false); }
    @Test void ordinaryMineHostRsvpAndCountsUseConsistentSnapshot() throws Exception { concurrentRead(true); }
    private static void concurrentRead(boolean mine) throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            var queried=new CountDownLatch(1);var release=new CountDownLatch(1);
            var gated=mock(EventAttendeeRepository.class,withSettings().defaultAnswer(
                    org.mockito.AdditionalAnswers.delegatesTo(f.attendeesRepo)));
            doAnswer(i->{
                var snapshot=f.attendeesRepo.readAttendanceSnapshots(i.getArgument(0),i.getArgument(1));
                queried.countDown();await(release);
                return snapshot;
            }).when(gated).readAttendanceSnapshots(eq(f.viewer.userId()),anyCollection());
            var projector=new EventProjector(f.cohostsRepo,gated,f.invitesRepo,mock(ProfileSummaries.class));
            var reader=f.newService(projector);
            var reading=pool.submit(()->f.tx.execute(s->mine
                    ?reader.mine(f.viewer,10,null).items().stream().filter(e->e.id().equals(f.event)).findFirst().orElseThrow()
                    :reader.get(f.viewer,f.event)));
            try{
                assertThat(queried.await(20,TimeUnit.SECONDS)).isTrue();
                assertAnswer(f.answer(f.viewer,RsvpStatus.GOING),RsvpStatus.GOING,1,0);
            }finally{release.countDown();}
            var view=reading.get(30,TimeUnit.SECONDS);
            assertThat(view.viewerRsvp()).isNull();
            assertThat(view.goingCount()).isZero();
            assertThat(view.interestedCount()).isZero();
            var current=f.read();
            assertAnswer(current,RsvpStatus.GOING,1,0);
        }
    }

    @Test void ordinaryConcurrentHostAndCohostSameInvitationIsOneDurableReceipt() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            f.seedCohost(f.first.userId());
            var a=pool.submit(()->f.tx.execute(s->f.service.invite(f.viewer,f.event,List.of(f.second.userId()))));
            var b=pool.submit(()->f.tx.execute(s->f.service.invite(f.first,f.event,List.of(f.second.userId()))));
            var combined=new ArrayList<UUID>();combined.addAll(a.get(30,TimeUnit.SECONDS));combined.addAll(b.get(30,TimeUnit.SECONDS));
            assertThat(combined).containsExactly(f.second.userId());
            assertThat(f.invitationCount()).isOne();
        }
    }

    @Test void ordinaryManagerRosterCurrentCountsAndStatusesRetainDistinctAnswers() {
        try(var f=new Fixture()){
            assertAnswer(f.answer(f.first,RsvpStatus.GOING),RsvpStatus.GOING,1,0);
            assertAnswer(f.answer(f.second,RsvpStatus.INTERESTED),RsvpStatus.INTERESTED,1,1);
            assertAnswer(f.answer(f.first,RsvpStatus.NOT_GOING),RsvpStatus.NOT_GOING,0,1);
            assertThat(f.attendees()).isEqualTo(2);
            assertThat(f.read().goingCount()).isZero();
            assertThat(f.read().interestedCount()).isOne();
        }
    }

    @Test void ordinaryAnonymousAndUnansweredReadHaveCurrentCountsWithoutOwnAnswer() {
        try(var f=new Fixture()){
            f.answer(f.first,RsvpStatus.GOING);
            var anonymous=f.tx.execute(s->f.service.get(null,f.event));
            var unanswered=f.tx.execute(s->f.service.get(f.second,f.event));
            for(var item:List.of(anonymous,unanswered)){
                assertThat(item.viewerRsvp()).isNull();
                assertThat(item.goingCount()).isOne();
                assertThat(item.interestedCount()).isZero();
            }
        }
    }

    @Test void missingCurrentEventRefusesInsteadOfInventingAttendance() {
        try(var f=new Fixture()){
            var projector=new EventProjector(f.cohostsRepo,f.attendeesRepo,f.invitesRepo,mock(ProfileSummaries.class));
            assertThatThrownBy(()->f.tx.execute(s->{
                var candidate=f.eventsRepo.findAnyById(f.event).orElseThrow();
                f.jdbc.update("DELETE FROM events_event WHERE id=?",f.event);
                return projector.project(f.viewer,candidate,NOW);
            })).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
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
        final EventRepository eventsRepo;
        final EventAttendeeRepository attendeesRepo;
        final EventInviteRepository invitesRepo;
        final EventCohostRepository cohostsRepo;
        final EventReminderRepository remindersRepo;
        final EventGate eventGate;
        final CommunityAccess communityAccess;
        final PrivacyDecisionService privacyService;
        final DomainEventPublisher domainEvents;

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
            var events = eventsRepo = factory.getRepository(EventRepository.class);
            var attendees = attendeesRepo = factory.getRepository(EventAttendeeRepository.class);
            var invites = invitesRepo = factory.getRepository(EventInviteRepository.class);
            var cohosts = cohostsRepo = factory.getRepository(EventCohostRepository.class);
            var privacy = privacyService = mock(PrivacyDecisionService.class);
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
            var communities = communityAccess = mock(CommunityAccess.class);
            eventGate = new EventGate(privacy, mock(AccountDirectory.class), communities, invites, cohosts);
            var projector = new EventProjector(cohosts, attendees, invites, mock(ProfileSummaries.class));
            signer = new SignedCursor(PropertiesFixture.defaults(), clock);
            remindersRepo=factory.getRepository(EventReminderRepository.class);
            domainEvents=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),new PlatformConfiguration().nexoraObjectMapper(),clock);
            service=newService(projector);
            event=event(viewer.userId(),NOW.plusSeconds(3600),EventVisibility.PUBLIC);
        }

        EventService newService(EventProjector projector){
            return new EventService(eventsRepo,attendeesRepo,invitesRepo,cohostsRepo,remindersRepo,
                    eventGate,projector,communityAccess,privacyService,mock(MediaAccess.class),mock(RateLimiter.class),
                    domainEvents,signer,PropertiesFixture.defaults(),clock,new EventMutationStore(emf));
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
        @Override public void close(){
            for(UUID id:ids)jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'eventRef'=?",id.toString());
            jdbc.batchUpdate("DELETE FROM events_event WHERE id=?",ids.stream().map(id->new Object[]{id}).toList());
            emf.close();
        }
    }
}
