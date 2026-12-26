package com.nexora.comments.domain;

import com.nexora.comments.api.CommentSort;
import com.nexora.comments.api.CommentView;
import com.nexora.comments.infrastructure.CommentControlRepository;
import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.event.DomainEventPublisher;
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
import java.util.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class HiddenCommentReceiptDbTest {
    @Test
    void hiddenCommenterReceiptIsSilentWithoutChangingPublicOrModeratorVisibility() {
        var ds=ThrowawayPostgres.dataSource();
        var cfg=new Configuration().addAnnotatedClass(CommentEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource",ds);
        cfg.setProperty("hibernate.hbm2ddl.auto","validate");
        UUID post=UUID.randomUUID(), postAuthor=UUID.randomUUID(), commenter=UUID.randomUUID(), unrelated=UUID.randomUUID();
        UUID root=UUID.randomUUID(), hiddenRoot=UUID.randomUUID(), hiddenReply=UUID.randomUUID(), selfHidden=UUID.randomUUID();
        Instant now=Instant.parse("2026-12-01T10:00:00Z");
        var props=PropertiesFixture.defaults();
        var clock=Clock.fixed(now,ZoneOffset.UTC);
        try(EntityManagerFactory emf=cfg.buildSessionFactory()) {
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            var tx=new TransactionTemplate(manager);
            var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var comments=new JpaRepositoryFactory(em).getRepository(CommentRepository.class);
            var posts=mock(PostAccess.class);
            var facts=new PostAccess.PostFacts(post,postAuthor,PostEntity.ReplySettings.EVERYONE);
            when(posts.resolveForActor(any(),eq(post))).thenReturn(Optional.of(facts));
            var safety=mock(CommentSafety.class);
            var graph=mock(SocialGraph.class);
            var gate=new CommentReaderGate(comments,posts,safety,graph);
            var limits=mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var keywords=mock(MutedKeywords.class);
            when(keywords.matcherFor(any(),any())).thenReturn(MutedKeywordMatcher.NONE);
            var privacy=mock(PrivacyDecisionService.class);
            var controls=mock(CommentControlRepository.class);
            var currentAccounts = mock(AccountDirectory.class);
            when(currentAccounts.lockStateForSecurityChange(any())).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
            var service=new CommentService(comments,controls,posts,privacy,gate,currentAccounts,
                    mock(ViewerReactions.class),mock(RateLimiter.class),mock(DomainEventPublisher.class),
                    clock,props,limits,new SignedCursor(props,clock),mock(LinkGuard.class),
                    mock(InteractionLimits.class),keywords);
            tx.executeWithoutResult(s -> {
                var visibleRoot=CommentEntity.topLevel(root,post,postAuthor,"Public root",CommentEntity.State.PUBLISHED,now.minusSeconds(5));
                em.persist(visibleRoot);
                em.persist(CommentEntity.topLevel(hiddenRoot,post,commenter,"Own root",CommentEntity.State.PUBLISHED,now.minusSeconds(4)));
                em.persist(CommentEntity.reply(hiddenReply,visibleRoot,commenter,"Own reply",CommentEntity.State.PUBLISHED,now.minusSeconds(3)));
                em.persist(CommentEntity.topLevel(selfHidden,post,postAuthor,"Self moderation",CommentEntity.State.PUBLISHED,now.minusSeconds(2)));
            });
            // Use the actual post author moderation command rather than setting the wire state.
            tx.executeWithoutResult(s -> {
                service.hide(principal(postAuthor),hiddenRoot);
                service.hide(principal(postAuthor),hiddenReply);
                service.hide(principal(postAuthor),selfHidden);
            });
            var own=tx.execute(s -> service.thread(principal(commenter),post,CommentSort.OLDEST,null,20));
            assertThat(own.items()).extracting(CommentView::id).containsExactly(root,hiddenRoot);
            var ownRoot=own.items().getLast();
            assertThat(ownRoot.body()).isEqualTo("Own root");
            assertThat(ownRoot.state()).isEqualTo("PUBLISHED");assertThat(ownRoot.pendingReview()).isFalse();
            assertThat(own.items().getFirst().replies()).singleElement().satisfies(r -> {
                assertThat(r.id()).isEqualTo(hiddenReply);assertThat(r.body()).isEqualTo("Own reply");
                assertThat(r.state()).isEqualTo("PUBLISHED");assertThat(r.pendingReview()).isFalse();
            });
            var stranger=tx.execute(s -> service.thread(principal(unrelated),post,CommentSort.OLDEST,null,20));
            assertThat(stranger.items()).extracting(CommentView::id).containsExactly(root);
            assertThat(stranger.items().getFirst().replies()).isEmpty();
            var ordinaryOwner=tx.execute(s -> service.thread(principal(postAuthor),post,CommentSort.OLDEST,null,20));
            assertThat(ordinaryOwner.items()).extracting(CommentView::id).containsExactly(root,selfHidden);
            assertThat(ordinaryOwner.items().getFirst().replies()).isEmpty();
            assertThat(ordinaryOwner.items().getLast().state()).isEqualTo("HIDDEN");
            // A trusted moderation snapshot uses the actual persisted state, never the ordinary wire mask.
            var snapshots=new CommentCaseSnapshotService(comments);
            assertThat(tx.execute(s -> snapshots.commentSnapshot(hiddenRoot).orElseThrow()).state()).isEqualTo("HIDDEN");
            assertThat(tx.execute(s -> snapshots.commentSnapshot(hiddenReply).orElseThrow()).state()).isEqualTo("HIDDEN");
            assertThat(tx.execute(s -> comments.findLive(hiddenRoot).orElseThrow()).getState()).isEqualTo(CommentEntity.State.HIDDEN);
            assertThat(tx.<Optional<CommentReaderGate.Resolved>>execute(s -> gate.resolve(principal(unrelated),hiddenRoot))).isEmpty();
            assertThat(tx.<Optional<CommentReaderGate.Resolved>>execute(s -> gate.resolve(principal(commenter),hiddenRoot))).isPresent();
        } finally {
            new JdbcTemplate(ds).update("DELETE FROM comments_comment WHERE post_id=? AND id IN (?,?,?,?)",
                    post,root,hiddenRoot,hiddenReply,selfHidden);
        }
    }

    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
