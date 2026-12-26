package com.nexora.comments.domain;

import com.nexora.comments.api.CommentSort;
import com.nexora.comments.api.CommentView;
import com.nexora.comments.infrastructure.CommentControlRepository;
import com.nexora.comments.infrastructure.CommentAccountErasure;
import com.nexora.comments.infrastructure.CommentErasureStore;
import com.nexora.comments.infrastructure.CommentAccountExport;
import com.nexora.platform.account.AccountExport;
import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.persistence.TableExporter;
import org.springframework.dao.DataIntegrityViolationException;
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

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommentErasureOrphanDbTest {
    @Test
    void rootErasureRetainsForeignRepliesAndWithholdsThread() {
        checkErasure(true);
    }

    @Test
    void middleErasureRetainsForeignDescendantsWithoutPromotion() {
        checkErasure(false);
    }

    private void checkErasure(boolean eraseRoot) {
        var ds=ThrowawayPostgres.dataSource();
        var cfg=new Configuration().addAnnotatedClass(CommentEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource",ds);
        cfg.setProperty("hibernate.hbm2ddl.auto","validate");
        UUID post=UUID.randomUUID(), postAuthor=UUID.randomUUID(), commenter=UUID.randomUUID(), unrelated=UUID.randomUUID();
        UUID root=UUID.randomUUID(), middle=UUID.randomUUID(), child=UUID.randomUUID(), grandchild=UUID.randomUUID(), sibling=UUID.randomUUID(), independent=UUID.randomUUID();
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
            var jdbc = new JdbcTemplate(ds);
            var owner = eraseRoot ? postAuthor : commenter;
            var survivingRootAuthor = eraseRoot ? postAuthor : unrelated;
            var middleAuthor = eraseRoot ? commenter : owner;
            tx.executeWithoutResult(s -> {
                var r = CommentEntity.topLevel(root,post,survivingRootAuthor,"Root body",CommentEntity.State.PUBLISHED,now.minusSeconds(6));
                em.persist(r);
                var m = CommentEntity.reply(middle,r,middleAuthor,"Middle body",CommentEntity.State.PUBLISHED,now.minusSeconds(5));
                em.persist(m);
                var c = CommentEntity.reply(child,m,unrelated,"Child body",CommentEntity.State.PUBLISHED,now.minusSeconds(4));
                em.persist(c);
                em.persist(CommentEntity.reply(grandchild,c,unrelated,"Grandchild body",CommentEntity.State.PUBLISHED,now.minusSeconds(3)));
                em.persist(CommentEntity.reply(sibling,r,unrelated,"Sibling body",CommentEntity.State.PUBLISHED,now.minusSeconds(2)));
                em.persist(CommentEntity.topLevel(independent,post,unrelated,"Independent body",CommentEntity.State.PUBLISHED,now.minusSeconds(1)));
            });
            var removed = eraseRoot ? root : middle;
            tx.executeWithoutResult(s -> new CommentAccountErasure(new TableEraser(jdbc), new CommentErasureStore(jdbc), posts).erase(owner));
            assertThat(jdbc.queryForObject("SELECT count(*) FROM comments_comment WHERE id=?", Long.class,removed)).isZero();
            var orphan = eraseRoot ? middle : child;
            assertThat(jdbc.queryForMap("SELECT parent_comment_id,root_comment_id,depth FROM comments_comment WHERE id=?",orphan))
                    .containsEntry("parent_comment_id",null).containsEntry("root_comment_id",root);
            assertThat(jdbc.queryForObject("SELECT depth FROM comments_comment WHERE id=?",Integer.class,orphan))
                    .isEqualTo(eraseRoot ? 1 : 2);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM comments_comment WHERE post_id=?",Long.class,post)).isEqualTo(5L);
            var viewer = principal(unrelated);
            for (UUID id : List.of(orphan, child, grandchild)) {
                assertThat(tx.<Optional<CommentReaderGate.Resolved>>execute(s -> gate.resolve(viewer,id))).isEmpty();
            }
            assertThat(tx.<Optional<CommentReaderGate.Resolved>>execute(s -> gate.resolve(viewer,independent))).isPresent();
            var thread = tx.execute(s -> service.thread(viewer,post,CommentSort.OLDEST,null,20));
            assertThat(thread.items()).extracting(CommentView::id)
                    .containsExactlyElementsOf(eraseRoot ? List.of(independent) : List.of(root, independent));
            if (!eraseRoot) {
                assertThat(thread.items().getFirst().replies()).extracting(CommentView::id).containsExactly(sibling);
            }
            var capture = new Capture();
            tx.executeWithoutResult(s -> new CommentAccountExport(new TableExporter(jdbc)).export(unrelated,capture));
            assertThat(capture.rows).extracting(r -> r.get("body"))
                    .containsExactlyElementsOf(eraseRoot
                            ? List.of("Child body", "Grandchild body", "Sibling body", "Independent body")
                            : List.of("Root body", "Child body", "Grandchild body", "Sibling body", "Independent body"));
            var ownChild = capture.rows.stream().filter(r -> "Child body".equals(r.get("body"))).findFirst().orElseThrow();
            assertThat(ownChild).containsEntry("root_comment_id",eraseRoot ? null : root)
                    .containsEntry("parent_comment_id",eraseRoot ? middle : null);
            assertThat(capture.rows).allSatisfy(r -> assertThat(r).doesNotContainValue(removed));
            assertThatThrownBy(() -> tx.execute(s -> service.create(principal(postAuthor),post,orphan,"Cannot reply to orphan")))
                    .isInstanceOfSatisfying(com.nexora.platform.error.NexoraException.class, failure ->
                            assertThat(failure.code()).isEqualTo(com.nexora.platform.error.ErrorCode.COMMENT_NOT_FOUND));
            if (eraseRoot) {
                var middleCapture = new Capture();
                tx.executeWithoutResult(s -> new CommentAccountExport(new TableExporter(jdbc)).export(commenter,middleCapture));
                assertThat(middleCapture.rows).singleElement().satisfies(row ->
                        assertThat(row).containsEntry("body","Middle body").containsEntry("root_comment_id",null)
                                .containsEntry("parent_comment_id",null));
            }
            assertThatThrownBy(() -> tx.executeWithoutResult(s -> jdbc.update(
                    "INSERT INTO comments_comment(id,post_id,author_id,parent_comment_id,root_comment_id,depth,body) VALUES (?,?,?,?,?,1,'Invalid new parent')",
                    UUID.randomUUID(),post,unrelated,UUID.randomUUID(),root)))
                    .isInstanceOf(DataIntegrityViolationException.class);
            assertThatThrownBy(() -> tx.executeWithoutResult(s -> jdbc.update(
                    "UPDATE comments_comment SET root_comment_id=? WHERE id=?",root,independent)))
                    .isInstanceOf(DataIntegrityViolationException.class);
        } finally {
            new JdbcTemplate(ds).update("DELETE FROM comments_comment WHERE post_id=?",post);
        }
    }

    private static final class Capture implements AccountExport.Sink {
        final List<Map<String,Object>> rows = new ArrayList<>();
        @Override public AccountExport.Dataset dataset(String name,String title,String description) {
            return new AccountExport.Dataset() {
                @Override public void row(Map<String,?> row) { rows.add(new LinkedHashMap<>(row)); }
                @Override public long rowCount() { return rows.size(); }
            };
        }
        @Override public void omit(String what,String why) { }
    }

    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
