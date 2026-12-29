package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostEvents;
import com.nexora.posts.api.PostCreated;
import com.nexora.posts.api.PostDeleted;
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

/** Exact native receipts and committed PostgreSQL transition timestamps; event/media ports are synthetic. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PostReceiptPrecisionDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00.123456789Z");

    @Test void ordinaryCreateReceiptMatchesCommittedTimestamp() {
        try(var f=new Fixture()) {
            var receipt=f.tx.execute(s->f.service.create(f.actor,PostService.CreatePostCommand.ordinary(
                    "Synthetic ordinary post",Audience.PUBLIC,null,true,"en",List.of(),List.of(),null)));
            f.ids.add(receipt.id());
            assertThat(receipt.createdAt()).isEqualTo(f.live(receipt.id()).getCreatedAt())
                    .isEqualTo(Instant.parse("2026-12-01T10:00:00.123457Z"));
            var event=org.mockito.ArgumentCaptor.forClass(PostCreated.class);
            verify(f.events).publish(event.capture());
            assertThat(event.getValue().createdAt()).isEqualTo(receipt.createdAt());
        }
    }

    @Test void ordinaryEditReceiptMatchesCommittedTimestamp() {
        try(var f=new Fixture()) {
            UUID id=f.post();
            var receipt=f.tx.execute(s->f.service.edit(f.actor,id,"Synthetic edited post"));
            assertThat(receipt.editedAt()).isEqualTo(f.live(id).getEditedAt())
                    .isEqualTo(Instant.parse("2026-12-01T10:00:00.123457Z"));
            var event=org.mockito.ArgumentCaptor.forClass(PostEvents.PostUpdated.class);
            verify(f.events).publish(event.capture());
            assertThat(event.getValue().editedAt()).isEqualTo(receipt.editedAt());
        }
    }

    @Test void ordinaryArchiveReceiptMatchesCommittedTimestampAndRepeat() {
        try(var f=new Fixture()) {
            UUID id=f.post();
            var receipt=f.tx.execute(s->f.service.archive(f.actor,id));
            var repeat=f.tx.execute(s->f.service.archive(f.actor,id));
            assertThat(receipt.archivedAt()).isEqualTo(f.live(id).getArchivedAt());
            assertThat(repeat.archivedAt()).isEqualTo(receipt.archivedAt());
            var event=org.mockito.ArgumentCaptor.forClass(PostEvents.PostArchived.class);
            verify(f.events).publish(event.capture());
            assertThat(event.getValue().occurredAt()).isEqualTo(receipt.archivedAt());
        }
    }

    @Test void ordinaryUnarchiveAndBodyEditPersistNormally() {
        try(var f=new Fixture()) {
            UUID id=f.post();
            f.tx.execute(s->f.service.archive(f.actor,id));
            var receipt=f.tx.execute(s->f.service.unarchive(f.actor,id));
            assertThat(receipt.archivedAt()).isNull();
            assertThat(f.live(id).getArchivedAt()).isNull();
            var edit=f.tx.execute(s->f.service.edit(f.actor,id,"Synthetic edited post"));
            assertThat(edit.body()).isEqualTo(f.live(id).getBody()).isEqualTo("Synthetic edited post");
        }
    }

    @Test void belowHalfMicrosecondRoundsDownRatherThanChangingPersistedTransition() {
        try(var f=new Fixture(Instant.parse("2026-12-01T10:00:00.123456499Z"))) {
            UUID id=f.post();
            var receipt=f.tx.execute(s->f.service.archive(f.actor,id));
            assertThat(receipt.archivedAt()).isEqualTo(f.live(id).getArchivedAt())
                    .isEqualTo(Instant.parse("2026-12-01T10:00:00.123456Z"));
        }
    }

    @Test void roundsAcrossSecondWithoutChangingRawEditWindowDecision() {
        Instant boundary=Instant.parse("2026-12-01T10:00:01Z");
        try(var f=new Fixture(boundary.minusNanos(211))) {
            UUID id=f.post();
            Instant created=boundary.minus(PropertiesFixture.defaults().limits().postEditWindow());
            f.jdbc.update("UPDATE posts_post SET created_at=? WHERE id=?",
                    java.sql.Timestamp.from(created),id);
            var receipt=f.tx.execute(s->f.service.edit(f.actor,id,"Synthetic edit before deadline"));
            assertThat(receipt.editedAt()).isEqualTo(f.live(id).getEditedAt()).isEqualTo(boundary);
        }
    }

    @Test void exactHalfMicrosecondRoundsUp() {
        try(var f=new Fixture(Instant.parse("2026-12-01T10:00:00.123456500Z"))) {
            UUID id=f.post();
            var receipt=f.tx.execute(s->f.service.archive(f.actor,id));
            assertThat(receipt.archivedAt()).isEqualTo(f.live(id).getArchivedAt())
                    .isEqualTo(Instant.parse("2026-12-01T10:00:00.123457Z"));
        }
    }

    @Test void ordinaryPlainRepostCreationReceiptMatchesCommittedTimestampAndRepeat() {
        try(var f=new Fixture()) {
            UUID root=f.post();
            when(f.visibility.decide(any(),any())).thenReturn(com.nexora.privacy.api.PrivacyDecision.allow());
            var receipt=f.tx.execute(s->f.service.share(f.actor,root,null,Audience.PUBLIC));
            f.ids.add(receipt.id());
            var repeat=f.tx.execute(s->f.service.share(f.actor,root,null,Audience.PUBLIC));
            assertThat(receipt.id()).isEqualTo(repeat.id());
            assertThat(receipt.createdAt()).isEqualTo(f.live(receipt.id()).getCreatedAt())
                    .isEqualTo(repeat.createdAt()).isEqualTo(Instant.parse("2026-12-01T10:00:00.123457Z"));
            var event=org.mockito.ArgumentCaptor.forClass(PostCreated.class);
            verify(f.events).publish(event.capture());
            assertThat(event.getValue().createdAt()).isEqualTo(receipt.createdAt());
        }
    }

    @Test void ordinaryQuoteReceiptMatchesCommittedTimestampAndEvent() {
        Instant clock=Instant.parse("2026-12-01T10:00:00.123456499Z");
        try(var f=new Fixture(clock)) {
            UUID root=f.post();
            when(f.visibility.decide(any(),any())).thenReturn(com.nexora.privacy.api.PrivacyDecision.allow());
            var receipt=f.tx.execute(s->f.service.share(f.actor,root,"Ordinary quote",Audience.PUBLIC));
            f.ids.add(receipt.id());
            assertThat(receipt.body()).isEqualTo("Ordinary quote");
            assertThat(receipt.createdAt()).isEqualTo(f.live(receipt.id()).getCreatedAt())
                    .isEqualTo(Instant.parse("2026-12-01T10:00:00.123456Z"));
            var event=org.mockito.ArgumentCaptor.forClass(PostCreated.class);
            verify(f.events).publish(event.capture());
            assertThat(event.getValue().createdAt()).isEqualTo(receipt.createdAt());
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
        final PostVisibility visibility = mock(PostVisibility.class);
        final List<UUID> ids = new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PostRepository posts;
        final PostService service;

        Fixture() {
            this(NOW);
        }

        @SuppressWarnings("unchecked")
        Fixture(Instant clockTime) {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class);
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
            service = new PostService(posts,entities,mock(CustomAudienceMemberRepository.class),mock(PostMediaRepository.class),
                    extractor,privacy,new VisibilityEvaluator(),visibility,
                    accounts,mock(ViewerReactions.class),media,mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class),mock(PollService.class),mock(RateLimiter.class),events,
                    mock(CommunityAccess.class),mock(PageAccess.class),clock,props,limits,mock(HashtagStore.class),
                    mock(SocialGraph.class),new SignedCursor(props,clock),new PostSchedulingProperties(true,null,null,0,0,null),
                    linkGuard,mock(ObjectProvider.class),mock(LinkPreviewStore.class),mock(LinkPreviewEnqueuer.class));
        }

        UUID post() {
            UUID id = UUID.randomUUID();
            ids.add(id);
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,kind,body,audience,state,created_at,updated_at)
                    VALUES (?,?,'TEXT','Origin fixture','PUBLIC','PUBLISHED',?,?)
                    """, id, owner, java.sql.Timestamp.from(NOW.minusSeconds(60)),
                    java.sql.Timestamp.from(NOW.minusSeconds(60)));
            return id;
        }

        PostEntity live(UUID id) {
            return tx.execute(s -> posts.findLive(id).orElseThrow());
        }

        @Override public void close() {
            ids.reversed().forEach(id -> jdbc.update("DELETE FROM posts_post WHERE id=? AND author_id=?",id,owner));
            emf.close();
        }
    }
}
