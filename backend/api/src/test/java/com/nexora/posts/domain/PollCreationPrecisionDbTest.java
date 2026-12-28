package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.*;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** New poll receipt and committed closing time agree at PostgreSQL precision; synthetic external ports. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PollCreationPrecisionDbTest {
    @Test void receiptRoundsUpToDurableClosingInstant() {
        assertCreation("2026-12-01T10:00:00.123456789Z", "2026-12-01T10:00:00.123457Z");
    }

    @Test void receiptRoundsDownToDurableClosingInstant() {
        assertCreation("2026-12-01T10:00:00.123456499Z", "2026-12-01T10:00:00.123456Z");
    }

    @Test void receiptCarriesToNextSecondWithoutChangingVotingDuration() {
        assertCreation("2026-12-01T10:00:00.999999500Z", "2026-12-01T10:00:01Z");
    }

    private void assertCreation(String raw, String canonical) {
        try (var f = new Fixture(Instant.parse(raw))) {
            var receipt = f.tx.execute(s -> f.service.create(f.actor,
                    PostService.CreatePostCommand.ordinary(null, Audience.PRIVATE, null, true,
                            "en", List.of(), List.of(), new PollService.CreatePollCommand(
                            "Synthetic poll", List.of("One", "Two"), false,
                            java.time.Duration.ofSeconds(300)))));
            assertThat(receipt).isNotNull();
            f.ids.add(receipt.id());
            var persisted = f.live(receipt.id());
            var fresh = f.tx.execute(s -> f.pollService.forPost(receipt.id(), f.owner).orElseThrow());
            Instant created = Instant.parse(canonical);
            assertThat(receipt.createdAt()).isEqualTo(created).isEqualTo(persisted.getCreatedAt());
            assertThat(receipt.poll().closesAt()).isEqualTo(created.plusSeconds(300))
                    .isEqualTo(fresh.closesAt());
            assertThat(receipt.poll().question()).isEqualTo("Synthetic poll");
            assertThat(receipt.poll().options()).extracting(com.nexora.posts.api.PollView.Option::label)
                    .containsExactly("One", "Two");
            assertThat(fresh.options()).isEqualTo(receipt.poll().options());
            assertThat(receipt.poll().multipleChoice()).isFalse();
            assertThat(receipt.poll().totalVotes()).isZero();
        }
    }

    private static NexoraPrincipal principal(UUID owner) {
        return new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final NexoraPrincipal actor = principal(owner);
        final DomainEventPublisher events = mock(DomainEventPublisher.class);
        final MediaAccess media = mock(MediaAccess.class);
        final List<UUID> ids = new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PostRepository posts;
        final PostService service;
        final PollService pollService;

        @SuppressWarnings("unchecked")
        Fixture(Instant clockTime) {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class).addAnnotatedClass(PollEntity.class).addAnnotatedClass(PollOptionEntity.class).addAnnotatedClass(PollVoteEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            posts = factory.getRepository(PostRepository.class);
            var entities = factory.getRepository(PostEntityRefRepository.class);
            var props = PropertiesFixture.defaults();
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var accounts = mock(AccountDirectory.class);
            when(accounts.findById(owner)).thenReturn(Optional.of(new AccountDirectory.Account(owner,
                    "fixture","Fixture", NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                    "en","UTC","ROW",null,false,false)));
            var extractor = mock(PostEntityExtractor.class);
            when(extractor.extract(any(),any(),any())).thenReturn(
                    new PostEntityExtractor.Extraction(List.of(),List.of()));
            var linkGuard = mock(LinkGuard.class);
            when(linkGuard.check(any(),any(),any())).thenReturn(new LinkGuard.Result(false,List.of()));
            var clock = Clock.fixed(clockTime, ZoneOffset.UTC);
            var privacy=mock(PrivacyDecisionService.class);
            when(privacy.settingsOf(owner)).thenReturn(com.nexora.privacy.api.PrivacySettings.defaults(owner,false));
            pollService = new PollService(factory.getRepository(PollRepository.class),factory.getRepository(PollOptionRepository.class),factory.getRepository(PollVoteRepository.class),posts,mock(PostVisibility.class),props,clock);
            service = new PostService(posts,entities,mock(CustomAudienceMemberRepository.class),mock(PostMediaRepository.class),
                    extractor,privacy,new VisibilityEvaluator(),mock(PostVisibility.class),
                    accounts,mock(ViewerReactions.class),media,mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class),pollService,mock(RateLimiter.class),events,
                    mock(CommunityAccess.class),mock(PageAccess.class),clock,props,limits,mock(HashtagStore.class),
                    mock(SocialGraph.class),new SignedCursor(props,clock),new PostSchedulingProperties(true,null,null,0,0,null),
                    linkGuard,mock(ObjectProvider.class),mock(LinkPreviewStore.class),mock(LinkPreviewEnqueuer.class));
        }

        PostEntity live(UUID id) {
            return tx.execute(s -> posts.findLive(id).orElseThrow());
        }

        @Override public void close() {
            ids.forEach(id -> jdbc.update("DELETE FROM posts_post WHERE id=? AND author_id=?",id,owner));
            emf.close();
        }
    }
}
