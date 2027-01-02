package com.nexora.stories.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.stories.api.StoryEvents;
import com.nexora.stories.api.StoryKind;
import com.nexora.stories.infrastructure.StoryPollVoteRepository;
import com.nexora.stories.infrastructure.StoryRepository;
import com.nexora.stories.infrastructure.StoryStickerRepository;
import com.nexora.stories.infrastructure.StoryViewRepository;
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

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertAll;
import static org.mockito.Mockito.*;
import static org.mockito.AdditionalAnswers.delegatesTo;

/** Ordinary text-only Story create/readback timestamps and event data, with no stickers or attachments. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class StoryReceiptTimestampDbTest {
    private static final Duration LIFETIME = Duration.ofHours(24);

    @Test void roundsUpExactlyLikePostgres() {
        check("2027-01-02T11:00:00.123456789Z", "2027-01-02T11:00:00.123457Z",
                LIFETIME, "2027-01-03T11:00:00.123457Z");
    }

    @Test void roundsDownExactlyLikePostgres() {
        check("2027-01-02T11:00:00.123456123Z", "2027-01-02T11:00:00.123456Z",
                LIFETIME, "2027-01-03T11:00:00.123456Z");
    }

    @Test void carriesAcrossSecondExactlyLikePostgres() {
        check("2027-01-02T11:00:00.999999789Z", "2027-01-02T11:00:01Z",
                LIFETIME, "2027-01-03T11:00:01Z");
    }

    @Test void alignedMicrosecondsRemainUnchanged() {
        check("2027-01-02T11:00:00.123456Z", "2027-01-02T11:00:00.123456Z",
                LIFETIME, "2027-01-03T11:00:00.123456Z");
    }

    @Test void fractionalConfiguredLifetimeRoundsRawExpiryIndependently() {
        check("2027-01-02T11:00:00.123456400Z", "2027-01-02T11:00:00.123456Z",
                LIFETIME.plusNanos(300), "2027-01-03T11:00:00.123457Z");
    }

    private static void check(String raw, String expectedCreated, Duration lifetime, String expectedExpires) {
        Instant operation = Instant.parse(raw);
        Instant created = Instant.parse(expectedCreated), expires = Instant.parse(expectedExpires);
        Clock clock = Clock.fixed(operation, ZoneOffset.UTC);
        var ds = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(ds);
        var cfg = new Configuration().addAnnotatedClass(StoryEntity.class).addAnnotatedClass(OutboxEvent.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID owner = UUID.randomUUID();
        var actor = principal(owner);
        var props = PropertiesFixture.defaults();
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var stories = factory.getRepository(StoryRepository.class);
            var stickers = mock(StoryStickerRepository.class);
            var views = mock(StoryViewRepository.class);
            var visibility = mock(StoryVisibility.class);
            when(visibility.visible(eq(actor), anyList())).thenAnswer(call -> call.getArgument(1));
            var media = mock(MediaAccess.class);
            var accounts = mock(AccountDirectory.class);
            when(accounts.findAllById(anyCollection())).thenReturn(List.of(new AccountDirectory.Account(owner,
                    "fixture", "Fixture", NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                    "en", "UTC", "ROW", null, false, false)));
            var effective = mock(EffectiveLimits.class);
            NexoraProperties.Limits configured = mock(NexoraProperties.Limits.class, delegatesTo(props.limits()));
            when(configured.storyDuration()).thenReturn(lifetime);
            when(effective.current()).thenReturn(configured);
            var json = new PlatformConfiguration().nexoraObjectMapper();
            var projector = new StoryProjector(stickers, views, media, accounts, mock(ProfileSummaries.class),
                    mock(ViewerReactions.class), mock(StoryPollVoteRepository.class), json, clock);
            var events = new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class), json, clock);
            var service = new StoryService(stories, views, stickers, visibility, projector, media, mock(SocialGraph.class),
                    mock(PrivacyDecisionService.class), accounts, mock(RateLimiter.class), events,
                    new SignedCursor(props, clock), props, effective, json, clock);

            var first = tx.execute(s -> service.create(actor, new StoryService.CreateCommand(
                    StoryKind.TEXT, null, "  Ordinary story  ", null, Audience.PUBLIC, List.of())));
            var read = tx.execute(s -> service.get(actor, first.id()));
            var sequence = tx.execute(s -> service.byAuthor(actor, owner));
            var persisted = tx.execute(s -> stories.findAnyById(first.id()).orElseThrow());
            assertThat(read.id()).isEqualTo(first.id());
            assertThat(first.authorId()).isEqualTo(owner);
            assertThat(first.kind()).isEqualTo(StoryKind.TEXT);
            assertThat(first.textBody()).isEqualTo("Ordinary story");
            assertThat(read.textBody()).isEqualTo(first.textBody());
            assertThat(first.audience()).isEqualTo(Audience.PUBLIC);
            assertThat(first.stickers()).isEmpty();
            assertThat(first.media()).isNull();
            assertThat(sequence).singleElement().satisfies(row -> assertThat(row.id()).isEqualTo(first.id()));
            verifyNoInteractions(media);
            var event = jdbc.queryForMap("""
                    SELECT payload->>'expiresAt' AS expires_at,payload->>'occurredAt' AS occurred_at
                    FROM platform_outbox_event WHERE aggregate_id=? AND event_type=?
                    """, first.id(), StoryEvents.StoryPublished.TYPE);
            assertAll("ordinary Story receipt and committed time",
                    () -> assertThat(List.of(first.createdAt(), read.createdAt(), sequence.getFirst().createdAt(),
                            persisted.getCreatedAt())).containsOnly(created),
                    () -> assertThat(List.of(first.expiresAt(), read.expiresAt(), sequence.getFirst().expiresAt(),
                            persisted.getExpiresAt(), Instant.parse((String) event.get("expires_at")))).containsOnly(expires),
                    () -> assertThat(Instant.parse((String) event.get("occurred_at"))).isEqualTo(operation),
                    () -> assertThat(Duration.between(first.createdAt(), first.expiresAt()))
                            .isEqualTo(Duration.between(created, expires)));
        } finally {
            jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'authorId'=? AND event_type=?",
                    owner.toString(), StoryEvents.StoryPublished.TYPE);
            jdbc.update("DELETE FROM stories_story WHERE author_id=?", owner);
        }
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }
}
