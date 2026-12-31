package com.nexora.events.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.events.api.EventView;
import com.nexora.events.api.EventVisibility;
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

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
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

/** Ordinary upcoming UTC start-date discovery on disposable PostgreSQL. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EventDateDiscoveryDbTest {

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
    void inclusiveUtcDatesPreserveExactTiesAndOrdinaryUpcomingBounds() {
        tx.executeWithoutResult(status -> {
            UUID host = UUID.randomUUID();
            NexoraPrincipal viewer = principal(UUID.randomUUID());
            Instant start = Instant.parse("2026-12-26T00:00:00Z");
            Instant last = Instant.parse("2026-12-27T23:59:59.999999Z");
            UUID before = UUID.randomUUID(), after = UUID.randomUUID(), cancelled = UUID.randomUUID();
            em.persist(event(before, host, null, EventVisibility.PUBLIC, start.minusNanos(1000)));
            em.persist(event(A, host, null, EventVisibility.PUBLIC, start));
            em.persist(event(B, host, null, EventVisibility.PUBLIC, start));
            em.persist(event(C, host, null, EventVisibility.PUBLIC, last));
            em.persist(event(after, host, null, EventVisibility.PUBLIC, last.plusNanos(1000)));
            EventEntity cancelledEvent = event(cancelled, host, null, EventVisibility.PUBLIC, start.plusSeconds(60));
            cancelledEvent.cancel("Ordinary cancelled fixture");
            em.persist(cancelledEvent);
            em.flush();
            em.clear();
            EventService service = service(UUID.randomUUID(), Set.of());
            Page<EventView> first = service.discoverByDate(viewer, "2026-12-26", "2026-12-27", 1, null);
            assertThat(first.items()).extracting(EventView::id).containsExactly(A);
            assertThat(first.nextCursor()).isNotBlank();
            assertThat(first.totalCount()).isNull();
            Page<EventView> second = service.discoverByDate(viewer, "2026-12-26", "2026-12-27", 1, first.nextCursor());
            assertThat(second.items()).extracting(EventView::id).containsExactly(B);
            Page<EventView> third = service.discoverByDate(viewer, "2026-12-26", "2026-12-27", 1, second.nextCursor());
            assertThat(third.items()).extracting(EventView::id).containsExactly(C);
            assertThat(third.nextCursor()).isNull();
            assertThat(third.items().getFirst().startsAt()).isEqualTo(last);
            assertThat(service.discoverByDate(viewer, "2026-12-26", "2026-12-26", 10, null).items())
                    .extracting(EventView::id).containsExactly(A, B);
            Page<EventView> anonymous = service.discoverByDate(null, "2026-12-26", "2026-12-27", 1, null);
            assertThat(anonymous.items()).extracting(EventView::id).containsExactly(A);
            assertThat(service.discoverByDate(null, "2026-12-26", "2026-12-27", 1, anonymous.nextCursor()).items())
                    .extracting(EventView::id).containsExactly(B);
            assertThatThrownBy(() -> service.discoverByDate(viewer, "2026-12-26", "2026-12-28", 1, first.nextCursor()))
                    .isInstanceOfSatisfying(NexoraException.class, e -> assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            status.setRollbackOnly();
        });
    }

    @Test
    void elapsedAndEmptyRangesAreTerminalAndCalendarValidationIsExact() {
        tx.executeWithoutResult(status -> {
            UUID host = UUID.randomUUID();
            em.persist(event(A, host, null, EventVisibility.PUBLIC, NOW.minusSeconds(1)));
            em.persist(event(B, host, null, EventVisibility.PUBLIC, NOW));
            em.flush();
            em.clear();
            EventService service = service(UUID.randomUUID(), Set.of());
            NexoraPrincipal viewer = principal(UUID.randomUUID());
            assertThat(service.discoverByDate(viewer, "2026-12-25", "2026-12-25", 10, null).items())
                    .extracting(EventView::id).containsExactly(B);
            for (String date : List.of("2026-12-24", "2026-12-29")) {
                Page<EventView> empty = service.discoverByDate(viewer, date, date, 10, null);
                assertThat(empty.items()).isEmpty();
                assertThat(empty.nextCursor()).isNull();
                assertThat(empty.totalCount()).isNull();
            }
            for (String bad : List.of("2026-2-01", "2026-02-29", "0000-01-01", "2026-12-25T00:00:00Z")) {
                assertThatThrownBy(() -> service.discoverByDate(viewer, bad, "2026-12-27", 10, null))
                        .isInstanceOfSatisfying(NexoraException.class, e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            }
            assertThatThrownBy(() -> service.discoverByDate(viewer, "2026-12-27", "2026-12-26", 10, null))
                    .isInstanceOfSatisfying(NexoraException.class, e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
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

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
