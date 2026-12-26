package com.nexora.moderation.infrastructure;

import com.nexora.comments.api.CommentAccess;
import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.messaging.api.MessageAccess;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.domain.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.RiskScores;
import com.nexora.posts.api.PostComposition;
import com.nexora.posts.domain.PostAccessService;
import com.nexora.posts.domain.PostEntity;
import com.nexora.posts.domain.PostEntityRef;
import com.nexora.posts.domain.PostVisibility;
import com.nexora.posts.infrastructure.CustomAudienceMemberRepository;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.shortvideo.domain.*;
import com.nexora.shortvideo.infrastructure.*;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.stories.api.StoryAccess;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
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

/** Real synthetic reel/post rows, visibility evaluator, canonical intake, case/report and transactional outbox. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ShortVideoReportDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void reelAndDirectCompanionReportsShareCanonicalCaseAndDuplicateBudget() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var joined = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var reel = pool.submit(() -> f.tx.execute(s -> {
                var receipt = f.service.file(f.first, f.command("SHORT_VIDEO", f.item));
                joined.countDown(); await(release); return receipt;
            }));
            try {
                assertThat(joined.await(20, TimeUnit.SECONDS)).isTrue();
                var direct = pool.submit(() -> f.file(f.second, "POST", f.post));
                assertThatThrownBy(() -> direct.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                var first = reel.get(30, TimeUnit.SECONDS);
                var second = direct.get(30, TimeUnit.SECONDS);
                assertThat(second.caseId()).isEqualTo(first.caseId());
                assertThat(first.reportId()).isNotEqualTo(second.reportId());
                assertThat(f.journal("moderation_case")).isOne();
                assertThat(f.journal("moderation_report")).isEqualTo(2);
                assertThat(f.jdbc.queryForList("SELECT target_type FROM moderation_report WHERE target_id=?",
                        String.class, f.post)).containsOnly("POST");
                assertThat(f.jdbc.queryForList("SELECT target_id FROM moderation_case WHERE id=?",
                        UUID.class, first.caseId())).containsExactly(f.post);
                code(ErrorCode.ALREADY_REPORTED, () -> f.file(f.first, "POST", f.post));
                code(ErrorCode.ALREADY_REPORTED, () -> f.file(f.second, "SHORT_VIDEO", f.item));
                assertThat(f.journal("moderation_report")).isEqualTo(2);
                assertThat(f.outbox()).isEqualTo(2);
                assertThat(f.jdbc.queryForList("""
                        SELECT payload->>'newCase' FROM platform_outbox_event
                         WHERE event_type='moderation.ReportCreated' AND payload->>'targetId'=?
                        """, String.class, f.post.toString())).containsExactlyInAnyOrder("true", "false");
                assertThat(f.jdbc.queryForObject("""
                        SELECT count(*) FROM platform_outbox_event WHERE event_type='moderation.ReportCreated'
                         AND payload->>'targetId'=? AND actor_id IS NULL AND payload->>'targetType'='POST'
                         AND NOT jsonb_exists(payload, 'reporterId') AND NOT jsonb_exists(payload, 'detail')
                        """, Integer.class, f.post.toString())).isEqualTo(2);
                assertThat(f.tx.<List<ReportService.Submitted>>execute(s -> f.service.mine(f.first, null, 20)))
                        .singleElement().satisfies(report -> {
                            assertThat(report.targetType()).isEqualTo("POST");
                            assertThat(report.reportId()).isEqualTo(first.reportId());
                        });
                assertThat(f.tx.<List<ReportService.Submitted>>execute(s -> f.service.mine(f.second, null, 20)))
                        .singleElement().satisfies(report -> assertThat(report.reportId()).isEqualTo(second.reportId()));
            } finally {
                release.countDown();
            }
        }
    }

    @Test void currentPrivacyAndCompanionAvailabilityGateBeforeAnyReportCaseOrEvent() {
        try (var f = new Fixture()) {
            f.tx.executeWithoutResult(s -> f.posts.findById(f.post).orElseThrow().changeAudience(Audience.PRIVATE));
            // The reel's cached PUBLIC audience is intentionally unchanged.
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, "SHORT_VIDEO", f.item));
            f.tx.executeWithoutResult(s -> f.posts.findById(f.post).orElseThrow().changeAudience(Audience.PUBLIC));
            when(f.safety.labelFor(ContentSafety.ContentType.POST, f.post)).thenReturn(Optional.of(
                    new ContentSafety.Label("REMOVED", true, false, false, List.of(), null)));
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, "SHORT_VIDEO", f.item));
            when(f.safety.labelFor(ContentSafety.ContentType.POST, f.post)).thenReturn(Optional.empty());
            f.tx.executeWithoutResult(s -> f.posts.findById(f.post).orElseThrow().softDelete(NOW));
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, "SHORT_VIDEO", f.item));
            assertThat(f.journal("moderation_case")).isZero();
            assertThat(f.journal("moderation_report")).isZero();
            assertThat(f.outbox()).isZero();
        }
    }

    @Test void missingDeletedUnpairedOrMismatchedReelNeverCreatesCaseAndSelfReportStillRefused() {
        try (var f = new Fixture()) {
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, "SHORT_VIDEO", UUID.randomUUID()));
            UUID unpaired = f.reel(f.author, null);
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, "SHORT_VIDEO", unpaired));
            UUID wrongOwner = f.reel(UUID.randomUUID(), f.post);
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, "SHORT_VIDEO", wrongOwner));
            code(ErrorCode.VALIDATION_FAILED, () -> f.file(principal(f.author), "SHORT_VIDEO", f.item));
            f.tx.executeWithoutResult(s -> f.items.findAnyById(f.item).orElseThrow().softDelete(NOW));
            code(ErrorCode.NOT_FOUND, () -> f.file(f.first, "SHORT_VIDEO", f.item));
            assertThat(f.journal("moderation_case")).isZero();
            assertThat(f.journal("moderation_report")).isZero();
            assertThat(f.outbox()).isZero();
        }
    }

    private static void code(ErrorCode expected, Runnable op) {
        assertThatThrownBy(op::run).isInstanceOfSatisfying(NexoraException.class,
                failure -> assertThat(failure.code()).isEqualTo(expected));
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID author = UUID.randomUUID(), post = UUID.randomUUID();
        final NexoraPrincipal first = principal(UUID.randomUUID()), second = principal(UUID.randomUUID());
        final List<UUID> reelIds = new ArrayList<>();
        final UUID item;
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PostRepository posts;
        final ShortVideoRepository items;
        final ContentSafety safety = mock(ContentSafety.class);
        final ReportService service;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class)
                    .addAnnotatedClass(ShortVideoEntity.class).addAnnotatedClass(CaseEntity.class)
                    .addAnnotatedClass(ReportEntity.class).addAnnotatedClass(DecisionEntity.class)
                    .addAnnotatedClass(AppealEntity.class).addAnnotatedClass(OutboxEvent.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            posts = factory.getRepository(PostRepository.class);
            items = factory.getRepository(ShortVideoRepository.class);
            var cases = factory.getRepository(CaseRepository.class);
            var reports = factory.getRepository(ReportRepository.class);
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            var events = new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(), clock);

            var accounts = mock(AccountDirectory.class);
            when(accounts.findById(author)).thenReturn(Optional.of(new AccountDirectory.Account(
                    author, "fixture", "Fixture", NexoraPrincipal.AccountState.ACTIVE,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW", null, false, false)));
            var privacy = mock(PrivacyDecisionService.class);
            when(privacy.settingsOf(author)).thenReturn(PrivacySettings.defaults(author, false));
            when(privacy.relationshipFor(any(), eq(author))).thenAnswer(call -> {
                NexoraPrincipal reader = call.getArgument(0);
                return reader.userId().equals(author) ? Relationship.ownAccount(author)
                        : Relationship.none(reader.userId(), author);
            });
            when(safety.labelFor(any(), any())).thenReturn(Optional.empty());
            var visibility = new PostVisibility(privacy, new VisibilityEvaluator(), accounts,
                    mock(CustomAudienceMemberRepository.class), safety, mock(CommunityAccess.class));
            var access = new PostAccessService(posts, factory.getRepository(PostEntityRefRepository.class), visibility);
            var props = PropertiesFixture.defaults();
            var videoAccess = new ShortVideoService(items, mock(WatchEventRepository.class),
                    mock(WatchProgressRepository.class), new ShortVideoVisibility(access),
                    mock(ShortVideoProjector.class), mock(PostComposition.class), mock(SocialGraph.class),
                    mock(RateLimiter.class), events, new SignedCursor(props, clock), props, clock);
            var messages = mock(MessageAccess.class);
            var targets = new ReportableTargetResolver(access, mock(CommentAccess.class), mock(StoryAccess.class),
                    videoAccess, messages, accounts, privacy, mock(CommunityAccess.class));
            var policies = mock(PolicyCatalogue.class);
            var reasons = new EnumMap<ReportReason, PolicyCatalogue.ReasonPolicy>(ReportReason.class);
            for (ReportReason reason : ReportReason.values()) {
                reasons.put(reason, new PolicyCatalogue.ReasonPolicy(reason, 2, Duration.ofHours(4), null, null));
            }
            when(policies.inForce()).thenReturn(new PolicyCatalogue.Policy(1, Instant.EPOCH, null,
                    reasons, Map.of("severityNorm", 40)));
            service = new ReportService(reports, cases, mock(SafetyLabelRepository.class), policies,
                    mock(TriageScorer.class), targets, messages, mock(RateLimiter.class), clock,
                    mock(AccountStandingService.class), new StaticListableBeanFactory().getBeanProvider(RiskScores.class),
                    accounts, events);

            tx.executeWithoutResult(s -> posts.save(PostEntity.publish(post, author, PostEntity.Kind.SHORT_VIDEO,
                    "Synthetic fixture", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW)));
            item = reel(author, post);
        }

        UUID reel(UUID reelAuthor, UUID companion) {
            UUID id = UUID.randomUUID();
            reelIds.add(id);
            tx.executeWithoutResult(s -> {
                var reel = ShortVideoEntity.publish(id, reelAuthor, UUID.randomUUID(), null,
                        "Synthetic fixture", 1000, Audience.PUBLIC, NOW);
                if (companion != null) reel.attachPost(companion);
                items.save(reel);
            });
            return id;
        }

        ReportService.Command command(String type, UUID id) {
            return new ReportService.Command("SPAM", type, id, "Synthetic fixture", false, "REELS");
        }

        ReportService.Receipt file(NexoraPrincipal reporter, String type, UUID id) {
            return tx.execute(s -> service.file(reporter, command(type, id)));
        }

        int journal(String table) {
            String sql = switch (table) {
                case "moderation_case" -> "SELECT count(*) FROM moderation_case WHERE target_id=?";
                case "moderation_report" -> "SELECT count(*) FROM moderation_report WHERE target_id=?";
                default -> throw new IllegalArgumentException("Unknown fixture journal");
            };
            return fixtureTargets().stream().mapToInt(id -> jdbc.queryForObject(sql, Integer.class, id)).sum();
        }

        List<UUID> fixtureTargets() {
            var ids = new ArrayList<>(reelIds);
            ids.add(post);
            return ids;
        }

        int outbox() {
            return fixtureTargets().stream().mapToInt(id -> jdbc.queryForObject("""
                    SELECT count(*) FROM platform_outbox_event WHERE event_type='moderation.ReportCreated'
                        AND payload->>'targetId'=?
                    """, Integer.class, id.toString())).sum();
        }

        @Override public void close() {
            jdbc.update("DELETE FROM platform_outbox_event WHERE event_type='moderation.ReportCreated' AND payload->>'targetId'=?",
                    post.toString());
            jdbc.update("DELETE FROM moderation_case WHERE target_id=?", post);
            for (UUID id : reelIds) {
                jdbc.update("DELETE FROM platform_outbox_event WHERE event_type='moderation.ReportCreated' AND payload->>'targetId'=?",
                        id.toString());
                jdbc.update("DELETE FROM moderation_case WHERE target_id=?", id);
                jdbc.update("DELETE FROM shortvideo_item WHERE id=?", id);
            }
            jdbc.update("DELETE FROM posts_post WHERE id=?", post);
            emf.close();
        }
    }
}
