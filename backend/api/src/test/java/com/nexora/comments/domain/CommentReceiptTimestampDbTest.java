package com.nexora.comments.domain;

import com.nexora.comments.api.CommentCreated;
import com.nexora.comments.api.CommentSort;
import com.nexora.comments.api.CommentView;
import com.nexora.comments.infrastructure.CommentControlRepository;
import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.domain.PostEntity;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.MutedKeywordMatcher;
import com.nexora.socialgraph.api.MutedKeywords;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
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
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertAll;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommentReceiptTimestampDbTest {
    @Test void roundsUpExactlyLikePostgres() {
        check("2027-01-02T11:00:00.123456789Z", "2027-01-02T11:00:00.123457Z");
    }

    @Test void roundsDownExactlyLikePostgres() {
        check("2027-01-02T11:00:00.123456123Z", "2027-01-02T11:00:00.123456Z");
    }

    @Test void carriesAcrossSecondExactlyLikePostgres() {
        check("2027-01-02T11:00:00.999999789Z", "2027-01-02T11:00:01Z");
    }

    @Test void exactMicrosecondsRemainUnchanged() {
        check("2027-01-02T11:00:00.123456Z", "2027-01-02T11:00:00.123456Z");
    }

    private static void check(String raw, String canonical) {
        Instant operation = Instant.parse(raw), expected = Instant.parse(canonical);
        var now = new AtomicReference<>(operation);
        var ds = ThrowawayPostgres.dataSource();
        var jdbc = new JdbcTemplate(ds);
        var cfg = new Configuration().addAnnotatedClass(CommentEntity.class).addAnnotatedClass(OutboxEvent.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID post = UUID.randomUUID(), author = UUID.randomUUID();
        var actor = principal(author);
        var props = PropertiesFixture.defaults();
        var clock = mock(Clock.class);
        when(clock.instant()).thenAnswer(call -> now.get());
        when(clock.getZone()).thenReturn(ZoneOffset.UTC);
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var comments = factory.getRepository(CommentRepository.class);
            var posts = mock(PostAccess.class);
            var facts = new PostAccess.PostFacts(post, author, PostEntity.ReplySettings.EVERYONE);
            when(posts.resolveForActor(any(), eq(post))).thenReturn(Optional.of(facts));
            var gate = new CommentReaderGate(comments, posts, mock(CommentSafety.class), mock(SocialGraph.class));
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var keywords = mock(MutedKeywords.class);
            when(keywords.matcherFor(any(), any())).thenReturn(MutedKeywordMatcher.NONE);
            var privacy = mock(PrivacyDecisionService.class);
            when(privacy.relationshipFor(any(), eq(author))).thenReturn(Relationship.ownAccount(author));
            var accounts = mock(AccountDirectory.class);
            when(accounts.lockStateForSecurityChange(eq(author))).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
            var events = new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(), clock);
            var service = new CommentService(comments, mock(CommentControlRepository.class), posts, privacy, gate,
                    accounts, mock(ViewerReactions.class), mock(RateLimiter.class), events, clock, props, limits,
                    new SignedCursor(props, clock), mock(LinkGuard.class), mock(InteractionLimits.class), keywords);
            var root = tx.execute(s -> service.create(actor, post, null, "Ordinary root"));
            now.set(operation.plusSeconds(1));
            var reply = tx.execute(s -> service.create(actor, post, root.id(), "Ordinary reply"));
            var initial = tx.execute(s -> service.thread(actor, post, CommentSort.OLDEST, null, 20)).items();
            assertThat(initial).singleElement().satisfies(row -> {
                assertThat(row.id()).isEqualTo(root.id());
                assertThat(row.body()).isEqualTo("Ordinary root");
                assertThat(row.replyCount()).isOne();
                assertThat(row.replies()).singleElement().satisfies(child -> {
                    assertThat(child.id()).isEqualTo(reply.id());
                    assertThat(child.parentCommentId()).isEqualTo(root.id());
                    assertThat(child.body()).isEqualTo("Ordinary reply");
                });
            });
            now.set(operation.plusSeconds(2));
            var editedRoot = tx.execute(s -> service.edit(actor, root.id(), "Edited root"));
            now.set(operation.plusSeconds(3));
            var editedReply = tx.execute(s -> service.edit(actor, reply.id(), "Edited reply"));
            var finalRows = tx.execute(s -> service.thread(actor, post, CommentSort.OLDEST, null, 20)).items();
            assertThat(finalRows).hasSize(1);
            var finalRoot = finalRows.getFirst();
            assertThat(finalRoot.replies()).hasSize(1);
            var finalReply = finalRoot.replies().getFirst();
            assertThat(finalRoot.body()).isEqualTo("Edited root");
            assertThat(finalReply.body()).isEqualTo("Edited reply");
            assertThat(finalRoot.replyCount()).isOne();
            assertThat(finalReply.parentCommentId()).isEqualTo(root.id());
            verify(posts, times(2)).adjustCommentCount(post, 1);
            assertThat(jdbc.queryForObject("""
                    SELECT count(*) FROM platform_outbox_event WHERE payload->>'postId'=? AND event_type=?
                    """, Integer.class, post.toString(), CommentCreated.TYPE)).isEqualTo(2);
            assertAll("ordinary comment receipts and committed timestamps",
                    () -> assertCreatedEvent(jdbc, root.id(), expected, operation),
                    () -> assertCreatedEvent(jdbc, reply.id(), expected.plusSeconds(1), operation.plusSeconds(1)),
                    () -> assertThat(List.of(root.createdAt(), initial.getFirst().createdAt(),
                            editedRoot.createdAt(), finalRoot.createdAt())).containsOnly(expected),
                    () -> assertThat(List.of(reply.createdAt(), initial.getFirst().replies().getFirst().createdAt(),
                            editedReply.createdAt(), finalReply.createdAt())).containsOnly(expected.plusSeconds(1)),
                    () -> assertThat(List.of(editedRoot.editedAt(), finalRoot.editedAt())).containsOnly(expected.plusSeconds(2)),
                    () -> assertThat(List.of(editedReply.editedAt(), finalReply.editedAt())).containsOnly(expected.plusSeconds(3)));

            // The existing edit-window comparison still uses the raw operation clock.
            Instant cutoff = expected.plus(props.limits().commentEditWindow());
            now.set(cutoff.minusNanos(1));
            var lastAllowed = tx.execute(s -> service.edit(actor, root.id(), "Last allowed edit"));
            assertThat(lastAllowed.editedAt()).isEqualTo(cutoff);
            now.set(cutoff);
            assertThatThrownBy(() -> tx.execute(s -> service.edit(actor, root.id(), "After window")))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.COMMENT_EDIT_WINDOW_PASSED));
            assertThat(tx.execute(s -> service.thread(actor, post, CommentSort.OLDEST, null, 20))
                    .items().getFirst().body()).isEqualTo("Last allowed edit");

        } finally {
            jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'postId'=? AND event_type=?",
                    post.toString(), CommentCreated.TYPE);
            jdbc.update("DELETE FROM comments_comment WHERE post_id=?", post);
        }
    }

    private static void assertCreatedEvent(JdbcTemplate jdbc, UUID id, Instant expected, Instant operation) {
        var event = jdbc.queryForMap("""
                SELECT payload->>'createdAt' AS created_at,payload->>'occurredAt' AS occurred_at
                FROM platform_outbox_event WHERE aggregate_id=? AND event_type=?
                """, id, CommentCreated.TYPE);
        assertThat(Instant.parse((String) event.get("created_at"))).isEqualTo(expected);
        assertThat(Instant.parse((String) event.get("occurred_at"))).isEqualTo(operation);
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }
}
