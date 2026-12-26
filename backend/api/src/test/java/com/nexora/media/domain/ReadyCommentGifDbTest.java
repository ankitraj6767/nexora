package com.nexora.media.domain;

import com.nexora.media.api.AttachmentLimits;
import com.nexora.media.api.MediaAccess.AttachmentTarget;
import com.nexora.media.api.MediaAccess.CommentGifRef;
import com.nexora.media.api.MediaView;
import com.nexora.media.infrastructure.*;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.storage.ObjectStoragePort;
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
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ReadyCommentGifDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00Z");

    @Test
    void exactOwnerReadyGifOnlyAndExactLiveClaimBeforeRendering() {
        try (var f = new Fixture()) {
            UUID owner = UUID.randomUUID(), other = UUID.randomUUID(), comment = UUID.randomUUID();
            UUID valid = f.seed(owner, MediaAssetEntity.Kind.GIF, "ready");
            UUID foreign = f.seed(other, MediaAssetEntity.Kind.GIF, "ready");
            UUID legacy = f.seed(owner, MediaAssetEntity.Kind.GIF, "flattened");
            UUID missing = f.seed(owner, MediaAssetEntity.Kind.GIF, "missing");
            UUID image = f.seed(owner, MediaAssetEntity.Kind.IMAGE, "ready");
            UUID pending = f.seed(owner, MediaAssetEntity.Kind.GIF, "pending");
            UUID processing = f.seed(owner, MediaAssetEntity.Kind.GIF, "processing");
            UUID failed = f.seed(owner, MediaAssetEntity.Kind.GIF, "failed");
            UUID rejected = f.seed(owner, MediaAssetEntity.Kind.GIF, "rejected");
            UUID deleted = f.seed(owner, MediaAssetEntity.Kind.GIF, "deleted");
            UUID postGif = f.seed(owner, MediaAssetEntity.Kind.GIF, "ready");
            f.tx.execute(s -> f.media.attach(owner, AttachmentTarget.POST, UUID.randomUUID(), List.of(postGif)));

            for (UUID forbidden : List.of(foreign, image, pending, processing, failed, rejected, deleted, postGif, legacy, missing, UUID.randomUUID())) {
                assertThat(f.claim(owner, comment, forbidden)).isFalse();
            }
            assertThatThrownBy(() -> f.tx.execute(s -> f.media.attach(owner, AttachmentTarget.COMMENT, comment, List.of(valid))))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThat(f.claim(owner, comment, valid)).isTrue();
            assertThat(f.claim(owner, comment, valid)).isFalse();
            assertThat(f.claim(owner, UUID.randomUUID(), valid)).isFalse();
            assertThat(f.render(List.of(new CommentGifRef(comment, other, valid)))).isEmpty();
            assertThat(f.render(List.of(new CommentGifRef(UUID.randomUUID(), owner, valid)))).isEmpty();
            assertThat(f.render(List.of(new CommentGifRef(comment, owner, postGif)))).isEmpty();
            assertThat(f.render(List.of(new CommentGifRef(comment, owner, valid), new CommentGifRef(comment, other, foreign))))
                    .isEmpty();
            verifyNoInteractions(f.storage);

            assertThat(f.render(List.of(new CommentGifRef(comment, owner, valid),
                    new CommentGifRef(UUID.randomUUID(), owner, foreign))))
                    .containsOnlyKeys(comment);
            var view = f.render(List.of(new CommentGifRef(comment, owner, valid))).get(comment);
            assertThat(view.id()).isEqualTo(valid);
            assertThat(view.kind()).isEqualTo("GIF");
            assertThat(view.status()).isEqualTo("READY");
            assertThat(view.renditions()).singleElement().satisfies(r ->
                    assertThat(r.url()).isEqualTo("https://synthetic.invalid/ready.gif"));
            verify(f.storage, times(2)).presignRead(anyString(), eq(owner + "/" + valid + "/preview.gif"), any());
            verifyNoMoreInteractions(f.storage);

            f.tx.executeWithoutResult(s -> f.assets.findLive(valid).orElseThrow().softDelete(NOW));
            assertThat(f.render(List.of(new CommentGifRef(comment, owner, valid)))).isEmpty();
            verifyNoMoreInteractions(f.storage);
        }
    }

    @Test
    void oneConcurrentClaimWinsAndRolledBackClaimDoesNotConsumeAsset() throws Exception {
        try (var f = new Fixture()) {
            UUID owner = UUID.randomUUID(), first = UUID.randomUUID(), second = UUID.randomUUID();
            UUID asset = f.seed(owner, MediaAssetEntity.Kind.GIF, "ready");
            f.tx.executeWithoutResult(s -> {
                assertThat(f.media.claimReadyCommentGif(owner, first, asset)).isTrue();
                s.setRollbackOnly();
            });
            assertThat(f.render(List.of(new CommentGifRef(first, owner, asset)))).isEmpty();

            var executor = Executors.newFixedThreadPool(2);
            var start = new CountDownLatch(1);
            try {
                var a = executor.submit(() -> { start.await(); return f.claim(owner, first, asset); });
                var b = executor.submit(() -> { start.await(); return f.claim(owner, second, asset); });
                start.countDown();
                boolean one = a.get(20, TimeUnit.SECONDS), two = b.get(20, TimeUnit.SECONDS);
                assertThat(one ^ two).isTrue();
                UUID winner = one ? first : second, loser = one ? second : first;
                assertThat(f.render(List.of(new CommentGifRef(winner, owner, asset),
                        new CommentGifRef(loser, owner, asset)))).containsOnlyKeys(winner);
                verify(f.storage).presignRead(anyString(), eq(owner + "/" + asset + "/preview.gif"), any());
                verifyNoMoreInteractions(f.storage);
            } finally {
                executor.shutdownNow();
            }
        }
    }

    private static final class Fixture implements AutoCloseable {
        final javax.sql.DataSource ds = ThrowawayPostgres.dataSource();
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx;
        final MediaAssetRepository assets;
        final MediaService media;
        final ObjectStoragePort storage = mock(ObjectStoragePort.class);
        final List<UUID> ids = new ArrayList<>();

        Fixture() {
            var cfg = new Configuration().addAnnotatedClass(MediaAssetEntity.class)
                    .addAnnotatedClass(MediaVariantEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            assets = factory.getRepository(MediaAssetRepository.class);
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(PropertiesFixture.limits());
            when(storage.presignRead(anyString(), anyString(), any()))
                    .thenReturn(new ObjectStoragePort.PresignedRead("https://synthetic.invalid/ready.gif", NOW.plusSeconds(60)));
            media = new MediaService(assets, factory.getRepository(MediaVariantRepository.class),
                    mock(UploadTicketRepository.class), storage, mock(RateLimiter.class),
                    Clock.fixed(NOW, ZoneOffset.UTC), PropertiesFixture.defaults(), limits, mock(VideoTranscoder.class),
                    mock(HlsService.class), mock(AttachmentLimits.class), mock(CaptionRepository.class),
                    mock(CaptionProperties.class));
        }

        UUID seed(UUID owner, MediaAssetEntity.Kind kind, String state) {
            UUID id = UUID.randomUUID();
            ids.add(id);
            tx.executeWithoutResult(s -> {
                var asset = MediaAssetEntity.pending(id, owner, kind, owner + "/" + id + "/original.gif",
                        kind == MediaAssetEntity.Kind.GIF ? "image/gif" : "image/png", 128, NOW.minusSeconds(5));
                if (!state.equals("pending")) asset.markUploaded(128, NOW);
                switch (state) {
                    case "processing" -> asset.markProcessing(NOW);
                    case "failed" -> asset.markFailed("fixture");
                    case "rejected" -> asset.markRejected("fixture");
                    case "ready", "deleted", "flattened", "missing" -> asset.markReady(NOW);
                    default -> { }
                }
                if (state.equals("deleted")) asset.softDelete(NOW);
                em.persist(asset);
                if (state.equals("ready") || state.equals("flattened")) {
                    em.persist(new MediaVariantEntity(UUID.randomUUID(), id, MediaVariantEntity.Variant.ORIGINAL,
                            owner + "/" + id + "/preview.gif", state.equals("flattened") ? "image/png" : "image/gif", 128L, 16, 16, NOW));
                }
            });
            return id;
        }

        boolean claim(UUID owner, UUID comment, UUID asset) {
            return Boolean.TRUE.equals(tx.execute(s -> media.claimReadyCommentGif(owner, comment, asset)));
        }

        Map<UUID, MediaView> render(List<CommentGifRef> references) {
            return tx.execute(s -> media.renderReadyCommentGifs(references));
        }

        @Override public void close() {
            try { emf.close(); }
            finally {
                var jdbc = new JdbcTemplate(ds);
                ids.forEach(id -> jdbc.update("DELETE FROM media_asset WHERE id=?", id));
            }
        }
    }
}
