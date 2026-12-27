package com.nexora.media.domain;

import com.nexora.media.infrastructure.CaptionRepository;
import com.nexora.media.infrastructure.MediaAssetRepository;
import com.nexora.media.infrastructure.MediaVariantRepository;
import com.nexora.platform.storage.ObjectStoragePort;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.dao.DataIntegrityViolationException;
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
import java.util.UUID;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class HlsCodecMetadataDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00Z");

    @Test
    void exactStoredRungIsSignaledAndLegacyUnknownIsOmittedWithoutStorageProbe() {
        try (var f = new Fixture()) {
            f.seed(MediaVariantEntity.Variant.HLS_360, "avc1.4d401e", 640, 360);
            f.seed(MediaVariantEntity.Variant.HLS_480, null, 854, 480);
            f.seed(MediaVariantEntity.Variant.HLS_720, "avc1.4d401f,mp4a.40.2", 1280, 720);
            f.seed(MediaVariantEntity.Variant.HLS_1080, "avc1.4d4028,mp4a.40.2", 1920, 1080);
            var captured = f.tx.execute(status -> f.variants.findByAssetId(f.assetId).stream()
                    .sorted(java.util.Comparator.comparing(row -> row.getVariant().hlsHeight()))
                    .map(MediaVariantEntity::getHlsCodecs).toList());
            assertThat(captured).containsExactly("avc1.4d401e", null, "avc1.4d401f,mp4a.40.2", "avc1.4d4028,mp4a.40.2");
            long exp = NOW.plusSeconds(300).getEpochSecond();
            String playlist = f.tx.execute(status -> f.hls.master(f.assetId, exp,
                    f.hls.signature(f.assetId, "master.m3u8", exp)));
            List<String> declarations = playlist.lines().filter(x -> x.startsWith("#EXT-X-STREAM-INF:")).toList();
            assertThat(declarations).hasSize(4);
            assertThat(declarations.get(0)).contains("RESOLUTION=640x360,CODECS=\"avc1.4d401e\"");
            assertThat(declarations.get(1)).contains("RESOLUTION=854x480").doesNotContain("CODECS=");
            assertThat(declarations.get(2)).contains("CODECS=\"avc1.4d401f,mp4a.40.2\"");
            assertThat(declarations.get(3)).contains("CODECS=\"avc1.4d4028,mp4a.40.2\"");
            verifyNoInteractions(f.storage);
        }
    }

    @Test
    void databaseAndEntityRefuseMalformedOrNonHlsCodecMetadata() {
        try (var f = new Fixture()) {
            f.seed(MediaVariantEntity.Variant.POSTER, null, 640, 360);
            f.seed(MediaVariantEntity.Variant.HLS_360, "avc1.4d401e", 640, 360);
            assertThatThrownBy(() -> f.jdbc.update("UPDATE media_variant SET hls_codecs=? WHERE asset_id=? AND variant='POSTER'",
                    "avc1.4d401e", f.assetId)).isInstanceOf(DataIntegrityViolationException.class);
            assertThatThrownBy(() -> f.jdbc.update("UPDATE media_variant SET hls_codecs=? WHERE asset_id=? AND variant='HLS_360'",
                    "avc1.4d401f\"\n", f.assetId)).isInstanceOf(DataIntegrityViolationException.class);
            assertThatThrownBy(() -> new MediaVariantEntity(UUID.randomUUID(), f.assetId, MediaVariantEntity.Variant.POSTER,
                    "synthetic", "image/jpeg", 1L, 1, 1, 1, "avc1.4d401e", NOW))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThat(f.jdbc.queryForObject("SELECT hls_codecs FROM media_variant WHERE asset_id=? AND variant='HLS_360'",
                    String.class, f.assetId)).isEqualTo("avc1.4d401e");
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID assetId = UUID.randomUUID();
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final MediaAssetRepository assets;
        final MediaVariantRepository variants;
        final JdbcTemplate jdbc;
        final ObjectStoragePort storage = mock(ObjectStoragePort.class);
        final HlsService hls;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(MediaAssetEntity.class).addAnnotatedClass(MediaVariantEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            assets = factory.getRepository(MediaAssetRepository.class);
            variants = factory.getRepository(MediaVariantRepository.class);
            hls = new HlsService(assets, variants, storage, PropertiesFixture.defaults(),
                    Clock.fixed(NOW, ZoneOffset.UTC), mock(CaptionRepository.class), mock(CaptionProperties.class));
            tx.executeWithoutResult(status -> {
                var asset = MediaAssetEntity.pending(assetId, UUID.randomUUID(), MediaAssetEntity.Kind.VIDEO,
                        "synthetic/original", "video/mp4", 128, NOW.minusSeconds(5));
                asset.markUploaded(128, NOW);
                asset.markReady(NOW);
                assets.save(asset);
            });
        }

        void seed(MediaVariantEntity.Variant variant, String codecs, int width, int height) {
            tx.executeWithoutResult(status -> variants.save(new MediaVariantEntity(UUID.randomUUID(), assetId, variant,
                    "synthetic/" + variant.name(), variant.isHls() ? HlsService.PLAYLIST_TYPE : "image/jpeg",
                    128L, width, height, 800, codecs, NOW)));
        }

        @Override
        public void close() {
            jdbc.update("DELETE FROM media_asset WHERE id=?", assetId);
            emf.close();
        }
    }
}
