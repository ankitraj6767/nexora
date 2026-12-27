package com.nexora.events.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.events.api.EventAttendeeView;
import com.nexora.events.api.EventView;
import com.nexora.events.api.EventVisibility;
import com.nexora.events.api.RsvpStatus;
import com.nexora.events.infrastructure.EventAttendeeRepository;
import com.nexora.events.infrastructure.EventCohostRepository;
import com.nexora.events.infrastructure.EventInviteRepository;
import com.nexora.events.infrastructure.EventReminderRepository;
import com.nexora.events.infrastructure.EventRepository;
import com.nexora.events.infrastructure.EventMutationStore;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.profiles.api.ProfileSummary;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Real event and attendee keysets on disposable PostgreSQL, using synthetic policy decisions. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EventCursorPrivacyDbTest {

    private static final Instant NOW = Instant.parse("2026-12-25T10:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final UUID A = UUID.fromString("11111111-1111-4111-8111-111111111111");
    private static final UUID B = UUID.fromString("22222222-2222-4222-8222-222222222222");
    private static final UUID C = UUID.fromString("33333333-3333-4333-8333-333333333333");
    private static EntityManagerFactory emf;
    private static EntityManager em;
    private static TransactionTemplate tx;
    private static EventRepository events;
    private static EventAttendeeRepository attendees;
    private static EventInviteRepository invites;
    private static EventCohostRepository cohosts;

    @BeforeAll
    static void repositories() {
        var source = ThrowawayPostgres.dataSource();
        var config = new Configuration().addAnnotatedClass(EventEntity.class)
                .addAnnotatedClass(EventAttendeeEntity.class).addAnnotatedClass(EventInviteEntity.class)
                .addAnnotatedClass(EventCohostEntity.class);
        config.getProperties().put("hibernate.connection.datasource", source);
        config.setProperty("hibernate.hbm2ddl.auto", "validate");
        emf = config.buildSessionFactory();
        var manager = new JpaTransactionManager(emf);
        manager.setJpaDialect(new HibernateJpaDialect());
        manager.setDataSource(source);
        manager.afterPropertiesSet();
        tx = new TransactionTemplate(manager);
        em = SharedEntityManagerCreator.createSharedEntityManager(emf);
        var factory = new JpaRepositoryFactory(em);
        events = factory.getRepository(EventRepository.class);
        attendees = factory.getRepository(EventAttendeeRepository.class);
        invites = factory.getRepository(EventInviteRepository.class);
        cohosts = factory.getRepository(EventCohostRepository.class);
    }

    @AfterAll
    static void close() {
        if (emf != null) {
            emf.close();
        }
    }

    @Test
    void discoveryAndSearchContinueFromVisibleRowsAndIgnoreCommunityAndBlockedCandidates() {
        tx.executeWithoutResult(status -> {
            UUID blockedHost = UUID.randomUUID();
            UUID visibleHost = UUID.randomUUID();
            UUID communityId = UUID.randomUUID();
            NexoraPrincipal viewer = principal(UUID.randomUUID());
            Instant firstVisibleAt = NOW.plusSeconds(120).plusNanos(123_456_000);
            Instant secondVisibleAt = firstVisibleAt.plusNanos(1_000);
            Instant thirdVisibleAt = secondVisibleAt.plusNanos(1_000);

            List<EventEntity> hidden = new ArrayList<>();
            for (int i = 0; i < 55; i++) {
                hidden.add(event(UUID.randomUUID(), blockedHost, null, EventVisibility.PUBLIC, NOW.plusSeconds(i + 1)));
            }
            hidden.add(event(UUID.randomUUID(), visibleHost, communityId,
                    EventVisibility.COMMUNITY, firstVisibleAt.plusNanos(5_000)));
            hidden.add(event(UUID.randomUUID(), UUID.randomUUID(), null,
                    EventVisibility.FRIENDS, firstVisibleAt.plusNanos(6_000)));
            hidden.add(event(UUID.randomUUID(), visibleHost, null,
                    EventVisibility.PRIVATE, firstVisibleAt.plusNanos(7_000)));
            for (EventEntity row : hidden) {
                em.persist(row);
            }
            em.persist(event(A, visibleHost, null, EventVisibility.PUBLIC, firstVisibleAt));
            em.persist(event(B, visibleHost, null, EventVisibility.PUBLIC, secondVisibleAt));
            em.persist(event(C, visibleHost, null, EventVisibility.PUBLIC, thirdVisibleAt));
            em.flush();
            em.clear();

            EventService service = service(blockedHost, Set.of());
            Page<EventView> first = service.discover(viewer, 1, null);
            assertThat(first.items()).extracting(EventView::id).containsExactly(A);
            assertVisibleCursor(first.nextCursor(), A, firstVisibleAt, hidden);
            Page<EventView> second = service.discover(viewer, 1, first.nextCursor());
            assertThat(second.items()).extracting(EventView::id).containsExactly(B);
            assertVisibleCursor(second.nextCursor(), B, secondVisibleAt, hidden);
            assertThat(service.discover(viewer, 1, second.nextCursor()).items())
                    .extracting(EventView::id).containsExactly(C);

            // Search's existing SQL sort intentionally truncates to milliseconds, then uses the UUID tie-break.
            Page<EventView> search = service.search(viewer, "syntheticcursor", true, 1, null);
            assertThat(search.items()).extracting(EventView::id).containsExactly(A);
            assertVisibleCursor(search.nextCursor(), A,
                    firstVisibleAt.truncatedTo(java.time.temporal.ChronoUnit.MILLIS), hidden);
            Page<EventView> search2 = service.search(viewer, "syntheticcursor", true, 2, search.nextCursor());
            assertThat(search2.items()).extracting(EventView::id).containsExactly(B, C);
            assertThat(search2.nextCursor()).isNull();

            Page<EventView> reverse = service.search(viewer, "syntheticcursor", false, 1, null);
            assertThat(reverse.items()).extracting(EventView::id).containsExactly(C);
            assertVisibleCursor(reverse.nextCursor(), C,
                    thirdVisibleAt.truncatedTo(java.time.temporal.ChronoUnit.MILLIS), hidden);
            assertThat(service.search(viewer, "syntheticcursor", false, 2, reverse.nextCursor()).items())
                    .extracting(EventView::id).containsExactly(B, A);

            // Old numeric cursor keys remain accepted for the lifetime of outstanding links.
            String old = signer().encode(Cursor.ofInstant(NOW.plusSeconds(55), hidden.get(54).getId(), viewer.userId(),
                    "events.discover", SignedCursor.filterHash("events.discover"), NOW));
            assertThat(service.discover(viewer, 1, old).items()).extracting(EventView::id).containsExactly(A);
            status.setRollbackOnly();
        });
    }

    @Test
    void managerRosterDoesNotExposeWithheldAttendeeKeysAndRetainsMicrosecondOrder() {
        tx.executeWithoutResult(status -> {
            NexoraPrincipal host = principal(UUID.randomUUID());
            NexoraPrincipal cohost = principal(UUID.randomUUID());
            NexoraPrincipal stranger = principal(UUID.randomUUID());
            UUID eventId = UUID.randomUUID();
            em.persist(event(eventId, host.userId(), null, EventVisibility.PRIVATE, NOW.plusSeconds(1000)));
            em.flush();
            em.persist(EventCohostEntity.of(eventId, cohost.userId(), NOW));
            List<UUID> hidden = new ArrayList<>();
            for (int i = 0; i < 55; i++) {
                UUID id = UUID.randomUUID();
                hidden.add(id);
                em.persist(EventAttendeeEntity.of(eventId, id, RsvpStatus.GOING, NOW.plusSeconds(100 + i)));
            }
            Instant at = NOW.plusSeconds(40).plusNanos(123_456_000);
            em.persist(EventAttendeeEntity.of(eventId, C, RsvpStatus.GOING, at.plusNanos(2_000)));
            em.persist(EventAttendeeEntity.of(eventId, B, RsvpStatus.GOING, at.plusNanos(1_000)));
            em.persist(EventAttendeeEntity.of(eventId, A, RsvpStatus.GOING, at));
            em.flush();
            em.clear();

            EventService service = service(UUID.randomUUID(), Set.of(A, B, C));
            Page<EventAttendeeView> first = service.roster(host, eventId, RsvpStatus.GOING, 1, null);
            assertThat(first.items()).extracting(EventAttendeeView::userId).containsExactly(C);
            String raw = readable(first.nextCursor());
            assertThat(raw).contains(C.toString(), at.plusNanos(2_000).toString());
            for (UUID id : hidden) {
                assertThat(raw).doesNotContain(id.toString());
            }
            assertThat(raw).doesNotContain(NOW.plusSeconds(100).toString());
            Page<EventAttendeeView> second = service.roster(host, eventId, RsvpStatus.GOING, 2, first.nextCursor());
            assertThat(second.items()).extracting(EventAttendeeView::userId).containsExactly(B, A);
            assertThat(second.nextCursor()).isNull();

            assertThat(service.roster(cohost, eventId, RsvpStatus.GOING, 3, null).items())
                    .extracting(EventAttendeeView::userId).containsExactly(C, B, A);
            assertThat(service.search(cohost, "syntheticcursor", true, 3, null).items())
                    .extracting(EventView::id).containsExactly(eventId);
            assertThat(service.search(stranger, "syntheticcursor", true, 3, null).items()).isEmpty();
            assertThatThrownBy(() -> service.roster(stranger, eventId, RsvpStatus.GOING, 3, null))
                    .isInstanceOfSatisfying(NexoraException.class,
                            ex -> assertThat(ex.code()).isEqualTo(ErrorCode.EVENT_NOT_FOUND));
            status.setRollbackOnly();
        });
    }

    @Test
    void invalidNewJoinLinksAreRejectedAndLegacyValuesNeverBecomeNavigationTargets() {
        tx.executeWithoutResult(status -> {
            NexoraPrincipal host = principal(UUID.randomUUID());
            NexoraPrincipal viewer = principal(UUID.randomUUID());
            NexoraPrincipal going = principal(UUID.randomUUID());
            EventService service = service(UUID.randomUUID(), Set.of(host.userId(),viewer.userId(),going.userId()));
            assertThatThrownBy(() -> service.create(host,new EventService.CreateCommand("Synthetic event",null,
                    EventVisibility.PUBLIC,null,null,NOW.plusSeconds(3600),null,"UTC",true,
                    "relative/path",null,null,null))).isInstanceOfSatisfying(NexoraException.class,
                    ex -> assertThat(ex.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThat(events.countByHostSince(host.userId(),NOW.minusSeconds(1))).isZero();
            EventView created = service.create(host,new EventService.CreateCommand("Synthetic event",null,
                    EventVisibility.PUBLIC,null,null,NOW.plusSeconds(3600),null,"UTC",true,
                    " https://example.invalid/meeting ",null,null,null));
            assertThat(created.onlineUrl()).isEqualTo("https://example.invalid/meeting");
            assertThat(service.get(viewer,created.id()).onlineUrl()).isNull();
            assertThat(service.rsvp(going,created.id(),RsvpStatus.GOING).onlineUrl())
                    .isEqualTo("https://example.invalid/meeting");

            em.flush();
            var jdbc = ThrowawayPostgres.jdbc();
            assertThat(jdbc.update("UPDATE events_event SET online_url=? WHERE id=? AND host_id=?",
                    "mailto:fixture@example.invalid",created.id(),host.userId())).isOne();
            em.clear();
            EventView legacy = service.get(host,created.id());
            assertThat(legacy.online()).isTrue();
            assertThat(legacy.onlineUrl()).isNull();
            assertThat(service.get(going,created.id()).onlineUrl()).isNull();
            assertThat(jdbc.queryForObject("SELECT online_url FROM events_event WHERE id=?",String.class,created.id()))
                    .isEqualTo("mailto:fixture@example.invalid");
            assertThatThrownBy(() -> service.update(host,created.id(),new EventService.UpdateCommand(
                    null,null,null,null,null,null,null,true,true,"relative/path",null,null,null)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            ex -> assertThat(ex.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            EventView repaired = service.update(host,created.id(),new EventService.UpdateCommand(
                    null,null,null,null,null,null,null,true,true," https://example.invalid/repaired ",null,null,null));
            assertThat(repaired.onlineUrl()).isEqualTo("https://example.invalid/repaired");
            em.flush();
            assertThat(jdbc.queryForObject("SELECT online_url FROM events_event WHERE id=?",String.class,created.id()))
                    .isEqualTo("https://example.invalid/repaired");
            assertThat(service.get(viewer,created.id()).onlineUrl()).isNull();
            assertThat(service.get(going,created.id()).onlineUrl()).isEqualTo("https://example.invalid/repaired");
            status.setRollbackOnly();
        });
    }

    private static EventService service(UUID blockedHost, Set<UUID> visibleProfiles) {
        PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
        when(privacy.canViewContentBatch(any(), any(), eq(ErrorCode.EVENT_NOT_FOUND))).thenAnswer(call -> {
            Map<UUID, Audience> audiences = call.getArgument(1);
            Map<UUID, PrivacyDecision> decisions = new HashMap<>();
            audiences.forEach((id, audience) -> decisions.put(id,
                    id.equals(blockedHost) || audience != Audience.PUBLIC
                    ? PrivacyDecision.denyNotFound(ErrorCode.EVENT_NOT_FOUND, PrivacyDecision.Rule.AUDIENCE, "withheld")
                    : PrivacyDecision.allow()));
            return decisions;
        });
        when(privacy.canViewContent(any(), any(), any(), eq(ErrorCode.EVENT_NOT_FOUND)))
                .thenReturn(PrivacyDecision.allow());
        when(privacy.canViewContent(any(), any(), any(), eq(false), any(), eq(ErrorCode.EVENT_NOT_FOUND)))
                .thenReturn(PrivacyDecision.allow());
        CommunityAccess communities = mock(CommunityAccess.class);
        ProfileSummaries profiles = mock(ProfileSummaries.class);
        when(profiles.summariesOf(any(), any())).thenAnswer(call -> {
            Collection<UUID> ids = call.getArgument(1);
            Map<UUID, ProfileSummary> summaries = new HashMap<>();
            for (UUID id : ids) {
                if (visibleProfiles.contains(id)) {
                    summaries.put(id, new ProfileSummary(id, "visible", "Visible", null, false));
                }
            }
            return summaries;
        });
        EventGate gate = new EventGate(privacy, mock(AccountDirectory.class), communities, invites, cohosts);
        EventProjector projector = new EventProjector(cohosts, attendees, invites, profiles);
        return new EventService(events, attendees, invites, cohosts, mock(EventReminderRepository.class),
                gate, projector, communities, privacy, mock(MediaAccess.class), mock(RateLimiter.class),
                mock(DomainEventPublisher.class), signer(), PropertiesFixture.defaults(), CLOCK, new EventMutationStore(emf));
    }

    private static SignedCursor signer() {
        return new SignedCursor(PropertiesFixture.defaults(), CLOCK);
    }

    private static EventEntity event(UUID id, UUID host, UUID community, EventVisibility visibility, Instant at) {
        return EventEntity.create(id, host, community, null, "Syntheticcursor event", null, visibility, at,
                at.plusSeconds(100), "UTC", false, null, null, null, null, NOW);
    }

    private static void assertVisibleCursor(String cursor, UUID visible, Instant at, List<EventEntity> hidden) {
        assertThat(cursor).isNotBlank();
        String raw = readable(cursor);
        assertThat(raw).contains(visible.toString(), at.toString());
        for (EventEntity item : hidden) {
            assertThat(raw).doesNotContain(item.getId().toString());
        }
    }

    private static String readable(String cursor) {
        return new String(Base64.getUrlDecoder().decode(cursor), StandardCharsets.UTF_8);
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
