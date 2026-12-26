package com.nexora.comments.domain;

import com.nexora.comments.api.CommentSort;
import com.nexora.comments.api.CommentView;
import com.nexora.comments.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.AttachmentLimits;
import com.nexora.media.domain.*;
import com.nexora.media.infrastructure.*;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.account.AccountExport;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.storage.ObjectStoragePort;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.domain.PostEntity;
import com.nexora.privacy.api.ContentLabel;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.*;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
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
class CommentGifDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00Z");

    @Test
    void defaultOffExactOwnCreateReceiptAndDeletionArchive() throws Exception {
        try (var f = new Fixture()) {
            UUID own = f.asset(f.postAuthor), foreign = f.asset(UUID.randomUUID());
            var disabled = f.service(false);
            var enabled = f.service(true);
            var owner = principal(f.postAuthor);
            assertThat(new CommentGifSupport(f.media,f.jdbc,false).available()).isFalse();
            assertThat(new CommentGifSupport(f.media,f.jdbc,true).available()).isTrue();
            assertError(ErrorCode.DEPENDENCY_UNAVAILABLE,
                    () -> f.tx.execute(s -> disabled.create(owner,f.post,null,null,own)));
            assertThat(f.attachment(own)).isNull();
            assertError(ErrorCode.VALIDATION_FAILED,
                    () -> f.tx.execute(s -> enabled.create(owner,f.post,null,"",null)));
            assertError(ErrorCode.MEDIA_NOT_FOUND,
                    () -> f.tx.execute(s -> enabled.create(owner,f.post,null,null,foreign)));
            assertThat(f.attachment(foreign)).isNull();
            assertThat(f.count()).isZero();

            var text = f.tx.execute(s -> disabled.create(owner,f.post,null,"Legacy text"));
            var textJson = new PlatformConfiguration().nexoraObjectMapper().writeValueAsString(text);
            assertThat(textJson).doesNotContain("gifUnavailable", "\"gif\"");
            var gif = f.tx.execute(s -> enabled.create(owner,f.post,null,null,own));
            assertThat(gif.body()).isEmpty();
            assertThat(gif.gif()).isNotNull();
            assertThat(gif.gif().id()).isEqualTo(own);
            assertThat(gif.gif().kind()).isEqualTo("GIF");
            assertThat(gif.gif().renditions()).singleElement().satisfies(r ->
                    assertThat(r.contentType()).isEqualTo("image/gif"));
            assertThat(gif.gifUnavailable()).isNull();
            assertThat(f.attachment(own)).isEqualTo(gif.id());
            f.tx.executeWithoutResult(s -> {
                f.media.releaseCommentGif(UUID.randomUUID(),gif.id(),own);
                f.media.releaseCommentGif(f.postAuthor,UUID.randomUUID(),own);
            });
            assertThat(f.attachment(own)).isEqualTo(gif.id());
            assertError(ErrorCode.MEDIA_NOT_FOUND,
                    () -> f.tx.execute(s -> enabled.create(owner,f.post,null,"Do not silently omit",own)));
            assertThat(f.count()).isEqualTo(2);
            var edited = f.tx.execute(s -> enabled.edit(owner,gif.id(),"Caption only"));
            assertThat(edited.gif().id()).isEqualTo(own);
            assertThat(edited.body()).isEqualTo("Caption only");

            f.tx.executeWithoutResult(s -> disabled.delete(owner,gif.id()));
            assertThat(f.attachment(own)).isNull();
            var capture = new Capture();
            f.tx.executeWithoutResult(s -> new CommentAccountExport(new TableExporter(f.jdbc)).export(f.postAuthor,capture));
            assertThat(capture.rows).filteredOn(r -> gif.id().equals(r.get("id"))).singleElement().satisfies(row ->
                    assertThat(row).containsEntry("gif_media_id",own).containsEntry("body","Caption only"));
        }
    }

    @Test
    void onlyVisibleUncollapsedGifGetsSignedAndAncestryErasureKeepsOtherAuthors() {
        try (var f = new Fixture()) {
            UUID replyAuthor = UUID.randomUUID(), viewer = UUID.randomUUID();
            UUID rootAsset = f.asset(f.postAuthor), replyAsset = f.asset(replyAuthor), heldAsset = f.asset(replyAuthor);
            UUID root = UUID.randomUUID(), reply = UUID.randomUUID(), held = UUID.randomUUID();
            f.tx.executeWithoutResult(s -> {
                var top = CommentEntity.topLevel(root,f.post,f.postAuthor,"spoiler",CommentEntity.State.PUBLISHED,NOW.minusSeconds(10));
                f.seed(top,rootAsset);
                f.seed(CommentEntity.reply(reply,top,replyAuthor,"Reply",CommentEntity.State.PUBLISHED,NOW.minusSeconds(9)),replyAsset);
                f.seed(CommentEntity.topLevel(held,f.post,replyAuthor,"Held",CommentEntity.State.HELD,NOW.minusSeconds(8)),heldAsset);
            });
            var disabledRead = f.service(false);
            var reader = principal(viewer);
            when(f.keywords.matcherFor(eq(viewer),any())).thenReturn(MutedKeywordMatcher.of(List.of("spoiler")));
            clearInvocations(f.storage);
            var page = f.tx.execute(s -> disabledRead.thread(reader,f.post,CommentSort.OLDEST,null,20));
            assertThat(page.items()).singleElement().satisfies(top -> {
                assertThat(top.id()).isEqualTo(root);
                assertThat(top.collapsed()).isTrue();
                assertThat(top.gif()).isNull();
                assertThat(top.gifUnavailable()).isNull();
                assertThat(top.replies()).singleElement().satisfies(r -> assertThat(r.gif().id()).isEqualTo(replyAsset));
            });
            verify(f.storage).presignRead(anyString(),eq(replyAuthor+"/"+replyAsset+"/original.gif"),any());
            verifyNoMoreInteractions(f.storage);

            clearInvocations(f.storage);
            var revealed = f.tx.execute(s -> disabledRead.thread(reader,f.post,CommentSort.OLDEST,null,20,true));
            assertThat(revealed.items().getFirst().gif().id()).isEqualTo(rootAsset);
            verify(f.storage).presignRead(anyString(),eq(f.postAuthor+"/"+rootAsset+"/original.gif"),any());

            // No comment-specific sensitive-content reveal exists. Keyword reveal must not bypass it.
            when(f.safety.labelsFor(any(),any())).thenReturn(Map.of(root,new ContentLabel(false,false,true)));
            clearInvocations(f.storage);
            var labelled = f.tx.execute(s -> disabledRead.thread(reader,f.post,CommentSort.OLDEST,null,20,true));
            assertThat(labelled.items().getFirst().gif()).isNull();
            assertThat(labelled.items().getFirst().gifUnavailable()).isTrue();
            verify(f.storage,never()).presignRead(anyString(),eq(f.postAuthor+"/"+rootAsset+"/original.gif"),any());

            // Blocking or removal of the root withholds descendants as well; no asset URLs at all.
            when(f.safety.labelsFor(any(),any())).thenReturn(Map.of());
            when(f.graph.blockedAmong(eq(viewer),any())).thenReturn(Set.of(f.postAuthor));
            clearInvocations(f.storage);
            assertThat(f.tx.execute(s -> disabledRead.thread(reader,f.post,CommentSort.OLDEST,null,20,true)).items()).isEmpty();
            verifyNoInteractions(f.storage);
            when(f.graph.blockedAmong(eq(viewer),any())).thenReturn(Set.of());
            when(f.safety.labelsFor(any(),any())).thenReturn(Map.of(root,new ContentLabel(true,false,false)));
            assertThat(f.tx.execute(s -> disabledRead.thread(reader,f.post,CommentSort.OLDEST,null,20,true)).items()).isEmpty();
            verifyNoInteractions(f.storage);

            when(f.safety.labelsFor(any(),any())).thenReturn(Map.of());
            var queue = f.tx.execute(s -> disabledRead.heldForReview(principal(f.postAuthor),f.post));
            assertThat(queue).singleElement().satisfies(item -> assertThat(item.gif().id()).isEqualTo(heldAsset));
            clearInvocations(f.storage);
            f.tx.executeWithoutResult(s -> new CommentAccountErasure(new TableEraser(f.jdbc), new CommentErasureStore(f.jdbc), f.posts).erase(f.postAuthor));
            assertThat(f.tx.execute(s -> disabledRead.thread(reader,f.post,CommentSort.OLDEST,null,20,true)).items()).isEmpty();
            verifyNoInteractions(f.storage);
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM comments_comment WHERE id=?",Long.class,reply)).isEqualTo(1);
            var capture = new Capture();
            f.tx.executeWithoutResult(s -> new CommentAccountExport(new TableExporter(f.jdbc)).export(replyAuthor,capture));
            assertThat(capture.rows).filteredOn(r -> reply.equals(r.get("id"))).singleElement().satisfies(row ->
                    assertThat(row).containsEntry("gif_media_id",replyAsset).containsEntry("root_comment_id",null));
        }
    }

    @Test
    void unavailableReadyClaimDoesNotCommitGifOnlyCommentAndVisibleMissingMediaIsExplicit() throws Exception {
        try (var f = new Fixture()) {
            UUID asset = f.asset(f.postAuthor);
            var service = f.service(true);
            var owner = principal(f.postAuthor);
            when(f.storage.presignRead(anyString(),anyString(),any())).thenThrow(new IllegalStateException("synthetic signing unavailable"));
            assertThatThrownBy(() -> f.tx.execute(s -> service.create(owner,f.post,null,null,asset)))
                    .isInstanceOf(IllegalStateException.class);
            assertThat(f.count()).isZero();
            assertThat(f.attachment(asset)).isNull();

            doReturn(new ObjectStoragePort.PresignedRead("https://synthetic.invalid/gif",NOW.plusSeconds(60)))
                    .when(f.storage).presignRead(anyString(),anyString(),any());
            var receipt = f.tx.execute(s -> service.create(owner,f.post,null,null,asset));
            f.tx.executeWithoutResult(s -> f.assets.findLive(asset).orElseThrow().softDelete(NOW));
            clearInvocations(f.storage);
            var item = f.tx.execute(s -> service.thread(owner,f.post,CommentSort.OLDEST,null,20)).items().getFirst();
            assertThat(item.id()).isEqualTo(receipt.id());
            assertThat(item.gif()).isNull();
            assertThat(item.gifUnavailable()).isTrue();
            assertThat(new PlatformConfiguration().nexoraObjectMapper().writeValueAsString(item))
                    .doesNotContain(asset.toString(), "synthetic.invalid");
            verifyNoInteractions(f.storage);
        }
    }

    @Test
    void crossPostHeldGifUsesOnlyCurrentVisiblePostAuthorsAndExactHeldAttachment() throws Exception {
        try (var f = new Fixture()) {
            UUID author = UUID.randomUUID(), asset = f.asset(author), held = UUID.randomUUID();
            UUID published = UUID.randomUUID(), publishedAsset = f.asset(author);
            f.tx.executeWithoutResult(s -> {
                f.seed(CommentEntity.topLevel(held, f.post, author, "", CommentEntity.State.HELD, NOW), asset);
                f.seed(CommentEntity.topLevel(published, f.post, author, "Published",
                        CommentEntity.State.PUBLISHED, NOW.plusSeconds(1)), publishedAsset);
            });
            var inbox = new CommentActivityService(new CommentActivityStore(f.jdbc), mock(AccountDirectory.class),
                    f.comments, f.posts, new CommentReaderGate(f.comments, f.posts, f.safety, f.graph),
                    new CommentGifSupport(f.media, f.jdbc, false));
            var rows = f.tx.execute(s -> inbox.heldOnPosts(List.of(f.post), null, null, 20));
            assertThat(rows).singleElement().satisfies(row -> {
                assertThat(row.commentId()).isEqualTo(held);
                assertThat(row.body()).isEmpty();
            });
            var owner = principal(f.postAuthor);
            var outsider = principal(UUID.randomUUID());
            clearInvocations(f.storage);
            var outsiderView = f.tx.execute(s -> inbox.gifsForOwnHeld(outsider, rows));
            assertThat(outsiderView).isEmpty();
            verify(f.posts).resolveForActor(outsider, f.post);
            verifyNoInteractions(f.storage);

            var current = f.tx.execute(s -> inbox.gifsForOwnHeld(owner, rows));
            assertThat(current).containsOnlyKeys(held);
            assertThat(current.get(held).gif().id()).isEqualTo(asset);
            assertThat(current.get(held).gifUnavailable()).isNull();
            verify(f.storage).presignRead(anyString(), eq(author + "/" + asset + "/original.gif"), any());

            // No caller-supplied identity can mint a URL. A stale/published row is not a held candidate.
            var wrong = new com.nexora.comments.api.CommentActivity.HeldComment(held, f.post,
                    UUID.randomUUID(), null, null, null, 0, "", "CONTROLS", NOW, null);
            var stale = new com.nexora.comments.api.CommentActivity.HeldComment(published, f.post,
                    author, null, null, null, 0, "Published", "CONTROLS", NOW, null);
            clearInvocations(f.storage);
            var staleView = f.tx.execute(s -> inbox.gifsForOwnHeld(owner, List.of(wrong, stale)));
            assertThat(staleView).isEmpty();
            verifyNoInteractions(f.storage);

            when(f.posts.resolveForActor(eq(owner), eq(f.post))).thenReturn(Optional.empty());
            var invisibleView = f.tx.execute(s -> inbox.gifsForOwnHeld(owner, rows));
            assertThat(invisibleView).isEmpty();
            verifyNoInteractions(f.storage);
            when(f.posts.resolveForActor(eq(owner), eq(f.post))).thenReturn(Optional.of(
                    new PostAccess.PostFacts(f.post, f.postAuthor, PostEntity.ReplySettings.EVERYONE)));

            // Same immediate-display label gate as the per-post owner queue.
            when(f.safety.labelsFor(any(), any())).thenReturn(Map.of(held, new ContentLabel(false, false, true)));
            var labelled = f.tx.execute(s -> inbox.gifsForOwnHeld(owner, rows));
            assertThat(labelled.get(held).gif()).isNull();
            assertThat(labelled.get(held).gifUnavailable()).isTrue();
            verifyNoInteractions(f.storage);
            when(f.safety.labelsFor(any(), any())).thenReturn(Map.of());
            f.tx.executeWithoutResult(s -> f.assets.findLive(asset).orElseThrow().softDelete(NOW));
            var missing = f.tx.execute(s -> inbox.gifsForOwnHeld(owner, rows));
            assertThat(missing.get(held).gif()).isNull();
            assertThat(missing.get(held).gifUnavailable()).isTrue();
            verifyNoInteractions(f.storage);
        }
    }

    private static void assertError(ErrorCode code, org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOfSatisfying(NexoraException.class,
                failure -> assertThat(failure.code()).isEqualTo(code));
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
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

    private static final class Fixture implements AutoCloseable {
        final javax.sql.DataSource ds = ThrowawayPostgres.dataSource();
        final JdbcTemplate jdbc = new JdbcTemplate(ds);
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx;
        final CommentRepository comments;
        final MediaService media;
        final MediaAssetRepository assets;
        final ObjectStoragePort storage = mock(ObjectStoragePort.class);
        final CommentSafety safety = mock(CommentSafety.class);
        final SocialGraph graph = mock(SocialGraph.class);
        final MutedKeywords keywords = mock(MutedKeywords.class);
        final PostAccess posts = mock(PostAccess.class);
        final EffectiveLimits limits = mock(EffectiveLimits.class);
        final UUID post=UUID.randomUUID(),postAuthor=UUID.randomUUID();
        final List<UUID> ownAssets = new ArrayList<>();
        final Clock clock=Clock.fixed(NOW,ZoneOffset.UTC);
        final com.nexora.platform.config.NexoraProperties props=PropertiesFixture.defaults();

        Fixture() {
            var cfg = new Configuration().addAnnotatedClass(CommentEntity.class).addAnnotatedClass(MediaAssetEntity.class)
                    .addAnnotatedClass(MediaVariantEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            tx=new TransactionTemplate(manager);
            em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            comments=factory.getRepository(CommentRepository.class);
            assets=factory.getRepository(MediaAssetRepository.class);
            when(limits.current()).thenReturn(props.limits());
            when(posts.resolveForActor(any(),eq(post))).thenReturn(Optional.of(
                    new PostAccess.PostFacts(post,postAuthor,PostEntity.ReplySettings.EVERYONE)));
            when(keywords.matcherFor(any(),any())).thenReturn(MutedKeywordMatcher.NONE);
            when(storage.presignRead(anyString(),anyString(),any()))
                    .thenReturn(new ObjectStoragePort.PresignedRead("https://synthetic.invalid/gif",NOW.plusSeconds(60)));
            media=new MediaService(assets,factory.getRepository(MediaVariantRepository.class),mock(UploadTicketRepository.class),
                    storage,mock(RateLimiter.class),clock,props,limits,mock(VideoTranscoder.class),mock(HlsService.class),
                    mock(AttachmentLimits.class),mock(CaptionRepository.class),mock(CaptionProperties.class));
        }

        CommentService service(boolean enabled) {
            var currentAccounts = mock(AccountDirectory.class);
            when(currentAccounts.lockStateForSecurityChange(any())).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
            return new CommentService(comments,mock(CommentControlRepository.class),posts,mock(PrivacyDecisionService.class),
                    new CommentReaderGate(comments,posts,safety,graph),currentAccounts,mock(ViewerReactions.class),
                    mock(RateLimiter.class),mock(DomainEventPublisher.class),clock,props,limits,new SignedCursor(props,clock),
                    mock(LinkGuard.class),mock(InteractionLimits.class),keywords,new CommentGifSupport(media,jdbc,enabled));
        }

        UUID asset(UUID owner) {
            UUID id=UUID.randomUUID(); ownAssets.add(id);
            tx.executeWithoutResult(s -> {
                var a = MediaAssetEntity.pending(id,owner,MediaAssetEntity.Kind.GIF,owner+"/"+id+"/upload.gif",
                        "image/gif",128,NOW.minusSeconds(5));
                a.markUploaded(128,NOW);a.markReady(NOW);em.persist(a);
                em.persist(new MediaVariantEntity(UUID.randomUUID(),id,MediaVariantEntity.Variant.ORIGINAL,
                        owner+"/"+id+"/original.gif","image/gif",128L,16,16,NOW));
            });
            return id;
        }

        void seed(CommentEntity c,UUID asset) {
            assertThat(media.claimReadyCommentGif(c.getAuthorId(),c.getId(),asset)).isTrue();
            c.attachClaimedGif(asset);em.persist(c);
        }

        UUID attachment(UUID asset) {
            return jdbc.queryForObject("SELECT attached_to_id FROM media_asset WHERE id=?",UUID.class,asset);
        }

        long count() { return jdbc.queryForObject("SELECT count(*) FROM comments_comment WHERE post_id=?",Long.class,post); }

        @Override public void close() {
            try { emf.close(); }
            finally {
                jdbc.update("DELETE FROM comments_comment WHERE post_id=?",post);
                ownAssets.forEach(id -> jdbc.update("DELETE FROM media_asset WHERE id=?",id));
            }
        }
    }
}
