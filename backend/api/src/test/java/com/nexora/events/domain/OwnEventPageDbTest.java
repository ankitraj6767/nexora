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

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Real owner-indexed event queries, current RSVP/invitation projection and synthetic privacy decisions. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class OwnEventPageDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void mineOrdersExactTiesAndOnlyHostedOrCurrentGoingInterested() {
        try (var f = new Fixture()) {
            f.hidden(55, NOW.plusSeconds(2));
            long prefix = UUID.randomUUID().getMostSignificantBits();
            UUID host = new UUID(prefix, 400), going = new UUID(prefix, 200), interested = new UUID(prefix, 100);
            f.event(host, f.viewer.userId(), NOW, EventVisibility.PUBLIC);
            f.rsvp(host, f.viewer.userId(), RsvpStatus.GOING); // duplicate host/RSVP, one row
            f.event(going, f.otherHost, NOW, EventVisibility.PUBLIC);
            f.rsvp(going, f.viewer.userId(), RsvpStatus.GOING);
            f.event(interested, f.otherHost, NOW.minusNanos(1000), EventVisibility.PRIVATE);
            f.rsvp(interested, f.viewer.userId(), RsvpStatus.INTERESTED);
            f.invite(interested, f.viewer.userId(), f.otherHost);
            UUID declined = f.event(f.otherHost, NOW.plusSeconds(4), EventVisibility.PUBLIC);
            f.rsvp(declined, f.viewer.userId(), RsvpStatus.NOT_GOING);
            UUID cohostOnly = f.event(f.otherHost, NOW.plusSeconds(5), EventVisibility.PUBLIC);
            f.jdbc.update("INSERT INTO events_cohost(event_id,user_id) VALUES (?,?)", cohostOnly, f.viewer.userId());
            UUID privateNoInvite = f.event(f.otherHost, NOW.plusSeconds(6), EventVisibility.PRIVATE);
            f.rsvp(privateNoInvite, f.viewer.userId(), RsvpStatus.GOING);
            UUID otherViewer = f.event(f.otherHost, NOW.plusSeconds(7), EventVisibility.PUBLIC);
            f.rsvp(otherViewer, UUID.randomUUID(), RsvpStatus.GOING);

            var a = f.mine(f.viewer, 2, null);
            assertThat(a.items()).extracting(EventView::id).containsExactly(host, going);
            assertThat(a.items()).allSatisfy(item -> assertThat(item.hostId().equals(f.viewer.userId())
                    || item.viewerRsvp() == RsvpStatus.GOING || item.viewerRsvp() == RsvpStatus.INTERESTED).isTrue());
            f.cursor(a.nextCursor(), "events.mine", going, NOW);
            assertThatThrownBy(() -> f.mine(principal(UUID.randomUUID()), 2, a.nextCursor()))
                    .isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> f.invitations(f.viewer, 2, a.nextCursor()))
                    .isInstanceOf(NexoraException.class);
            var b = f.mine(f.viewer, 2, a.nextCursor());
            assertThat(b.items()).extracting(EventView::id).containsExactly(interested);
            assertThat(b.nextCursor()).isNull();
            f.rsvpChange(interested, RsvpStatus.NOT_GOING);
            assertThat(f.mine(f.viewer, 2, a.nextCursor()).items()).isEmpty();
        }
    }

    @Test void invitationsOwnOnlySoonestFirstPrivateVisibleAndExactTies() {
        try (var f = new Fixture()) {
            f.hidden(55, NOW.minusSeconds(2));
            long prefix = UUID.randomUUID().getMostSignificantBits();
            UUID first = new UUID(prefix, 100), second = new UUID(prefix, 200), third = new UUID(prefix, 300);
            f.event(first, f.otherHost, NOW, EventVisibility.PRIVATE);
            f.invite(first, f.viewer.userId(), f.otherHost);
            f.event(second, f.otherHost, NOW, EventVisibility.PUBLIC);
            f.invite(second, f.viewer.userId(), f.otherHost);
            f.event(third, f.otherHost, NOW.plusNanos(1000), EventVisibility.PUBLIC);
            f.invite(third, f.viewer.userId(), f.otherHost);
            UUID other = f.event(f.otherHost, NOW.minusSeconds(5), EventVisibility.PUBLIC);
            f.invite(other, UUID.randomUUID(), f.otherHost);
            var a = f.invitations(f.viewer, 2, null);
            assertThat(a.items()).extracting(EventView::id).containsExactly(first, second);
            assertThat(a.items()).allMatch(EventView::viewerInvited);
            f.cursor(a.nextCursor(), "events.invites", second, NOW);
            assertThatThrownBy(() -> f.invitations(principal(UUID.randomUUID()), 2, a.nextCursor()))
                    .isInstanceOf(NexoraException.class);
            var b = f.invitations(f.viewer, 2, a.nextCursor());
            assertThat(b.items()).extracting(EventView::id).containsExactly(third);
            assertThat(b.nextCursor()).isNull();
            f.jdbc.update("DELETE FROM events_invite WHERE event_id=? AND invitee_id=?", third, f.viewer.userId());
            assertThat(f.invitations(f.viewer, 2, a.nextCursor()).items()).isEmpty();
        }
    }

    @Test void noVisibleAtWorkBoundIsUnavailableUnlessActuallyExhausted() {
        try (var f = new Fixture()) {
            List<UUID> hidden = f.hidden(EventService.OWN_EVENT_SCAN_MAX + 1, NOW);
            code(ErrorCode.DEPENDENCY_UNAVAILABLE, () -> f.mine(f.viewer, 2, null));
            code(ErrorCode.DEPENDENCY_UNAVAILABLE, () -> f.invitations(f.viewer, 2, null));
            f.jdbc.update("DELETE FROM events_event WHERE id=?", hidden.getFirst());
            var mine = f.mine(f.viewer, 2, null);
            var invites = f.invitations(f.viewer, 2, null);
            assertThat(mine.items()).isEmpty();
            assertThat(mine.nextCursor()).isNull();
            assertThat(invites.items()).isEmpty();
            assertThat(invites.nextCursor()).isNull();
        }
    }

    @Test void shortContinuationContainsOnlyVisibleBoundaryForBothOwnQueues() {
        try (var f = new Fixture()) {
            f.hidden(EventService.OWN_EVENT_SCAN_MAX + 1, NOW);
            UUID newest = f.event(f.viewer.userId(), NOW.plusSeconds(2), EventVisibility.PUBLIC);
            UUID oldest = f.event(f.otherHost, NOW.minusSeconds(2), EventVisibility.PUBLIC);
            f.invite(oldest, f.viewer.userId(), f.otherHost);
            var mine = f.mine(f.viewer, 2, null);
            assertThat(mine.items()).extracting(EventView::id).containsExactly(newest);
            f.cursor(mine.nextCursor(), "events.mine", newest, NOW.plusSeconds(2));
            var invitations = f.invitations(f.viewer, 2, null);
            assertThat(invitations.items()).extracting(EventView::id).containsExactly(oldest);
            f.cursor(invitations.nextCursor(), "events.invites", oldest, NOW.minusSeconds(2));
            code(ErrorCode.DEPENDENCY_UNAVAILABLE, () -> f.mine(f.viewer, 2, mine.nextCursor()));
            code(ErrorCode.DEPENDENCY_UNAVAILABLE, () -> f.invitations(f.viewer, 2, invitations.nextCursor()));
        }
    }

    private static void code(ErrorCode expected, Runnable operation) {
        assertThatThrownBy(operation::run).isInstanceOfSatisfying(NexoraException.class,
                e -> assertThat(e.code()).isEqualTo(expected));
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
            when(privacy.canViewContent(any(), any(), any(), eq(true), any(), eq(ErrorCode.EVENT_NOT_FOUND)))
                    .thenAnswer(call -> decision(call.getArgument(1), true));
            var communities = mock(CommunityAccess.class);
            var gate = new EventGate(privacy, mock(AccountDirectory.class), communities, invites, cohosts);
            var projector = new EventProjector(cohosts, attendees, invites, mock(ProfileSummaries.class));
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            signer = new SignedCursor(PropertiesFixture.defaults(), clock);
            service = new EventService(events, attendees, invites, cohosts, mock(EventReminderRepository.class),
                    gate, projector, communities, privacy, mock(MediaAccess.class), mock(RateLimiter.class),
                    mock(DomainEventPublisher.class), signer, PropertiesFixture.defaults(), clock, new EventMutationStore(emf));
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

        List<UUID> hidden(int count, Instant time) {
            List<UUID> hidden = new ArrayList<>();
            List<Object[]> eventArgs = new ArrayList<>(), attendeeArgs = new ArrayList<>(), inviteArgs = new ArrayList<>();
            for(int i=0;i<count;i++){
                UUID id=UUID.randomUUID(); hidden.add(id); ids.add(id);
                eventArgs.add(new Object[]{id,blockedHost,java.sql.Timestamp.from(time)});
                attendeeArgs.add(new Object[]{id,viewer.userId()});
                inviteArgs.add(new Object[]{id,viewer.userId(),blockedHost});
            }
            jdbc.batchUpdate("INSERT INTO events_event(id,host_id,title,starts_at) VALUES (?,?, 'Synthetic withheld',?)",eventArgs);
            jdbc.batchUpdate("INSERT INTO events_attendee(event_id,user_id,status) VALUES (?,?,'GOING')",attendeeArgs);
            jdbc.batchUpdate("INSERT INTO events_invite(event_id,invitee_id,inviter_id) VALUES (?,?,?)",inviteArgs);
            return hidden;
        }

        com.nexora.platform.pagination.Page<EventView> mine(NexoraPrincipal actor,int size,String token) {
            return tx.execute(s -> service.mine(actor,size,token));
        }

        com.nexora.platform.pagination.Page<EventView> invitations(NexoraPrincipal actor,int size,String token) {
            return tx.execute(s -> service.invitations(actor,size,token));
        }

        void cursor(String token,String endpoint,UUID id,Instant at){
            var value=signer.decode(token,viewer.userId(),endpoint,SignedCursor.filterHash(endpoint)).orElseThrow();
            assertThat(value.lastId()).isEqualTo(id);
            assertThat(value.sortKey()).isEqualTo(at.toString());
        }

        @Override public void close() {
            jdbc.batchUpdate("DELETE FROM events_event WHERE id=?", ids.stream().map(id -> new Object[]{id}).toList());
            emf.close();
        }
    }
}
