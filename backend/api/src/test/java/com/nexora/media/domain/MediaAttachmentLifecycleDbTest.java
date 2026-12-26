package com.nexora.media.domain;

import com.nexora.media.api.AttachmentLimits;
import com.nexora.media.api.MediaAccess.AttachmentTarget;
import com.nexora.media.infrastructure.*;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.storage.ObjectStoragePort;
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
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class MediaAttachmentLifecycleDbTest {
    @Test
    void confirmedUploadsAttachInGalleryOrderAndUnavailableAssetsAreOmitted() throws Exception {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(MediaAssetEntity.class)
                .addAnnotatedClass(UploadTicketEntity.class).addAnnotatedClass(MediaVariantEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID owner = UUID.randomUUID(), target = UUID.randomUUID();
        var now = Instant.parse("2026-12-01T10:00:00Z");
        Map<String,UUID> ids = new LinkedHashMap<>();
        for (String state : List.of("pending", "completed", "processing", "ready", "rejected", "retryable", "race")) {
            ids.put(state, UUID.randomUUID());
        }
        UUID ticketId = UUID.randomUUID();
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var assets = factory.getRepository(MediaAssetRepository.class);
            var tickets = factory.getRepository(UploadTicketRepository.class);
            var storage = mock(ObjectStoragePort.class);
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(PropertiesFixture.limits());
            var props = PropertiesFixture.defaults();
            var media = new MediaService(assets, mock(MediaVariantRepository.class), tickets, storage,
                    mock(RateLimiter.class), Clock.fixed(now, ZoneOffset.UTC), props, limits,
                    mock(VideoTranscoder.class), mock(HlsService.class), mock(AttachmentLimits.class),
                    mock(CaptionRepository.class), mock(CaptionProperties.class));
            UUID completed = ids.get("completed");
            String key = owner + "/" + completed + "/original.png";
            tx.executeWithoutResult(s -> {
                ids.forEach((state,id) -> {
                    var a = MediaAssetEntity.pending(id, owner, MediaAssetEntity.Kind.IMAGE,
                            owner + "/" + id + "/original.png", "image/png", 128, now.minusSeconds(5));
                    if (!state.equals("pending") && !state.equals("completed")) a.markUploaded(128, now);
                    if (state.equals("processing")) a.markProcessing(now);
                    if (state.equals("ready")) a.markReady(now);
                    if (state.equals("rejected")) a.markRejected("FIXTURE");
                    if (state.equals("retryable")) a.markFailed("fixture");
                    em.persist(a);
                });
                em.persist(new UploadTicketEntity(ticketId, completed, owner, "image/png", 128, key,
                        now.minusSeconds(5), now.plusSeconds(60)));
            });
            var principal = new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                    NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
            when(storage.head(props.storage().uploadsBucket(), key))
                    .thenReturn(Optional.of(new ObjectStoragePort.ObjectMetadata(key,128,"image/png","fixture",now)));
            assertThat(tx.execute(s -> media.completeUpload(principal,completed)).status()).isEqualTo("UPLOADED");
            assertThat(tx.execute(s -> media.completeUpload(principal,completed)).status()).isEqualTo("UPLOADED");
            verify(storage,times(1)).head(props.storage().uploadsBucket(),key);
            assertThat(tx.execute(s -> tickets.findById(ticketId).orElseThrow()).isConsumed()).isTrue();

            List<UUID> requested = List.of(ids.get("ready"), ids.get("pending"), completed, ids.get("processing"),
                    ids.get("rejected"), ids.get("retryable"), completed);
            List<UUID> expected = List.of(ids.get("ready"),completed,ids.get("processing"),ids.get("retryable"));
            assertThat(tx.<List<UUID>>execute(s -> media.attach(owner, AttachmentTarget.POST,target,requested)))
                    .containsExactlyElementsOf(expected);
            assertThat(tx.<List<UUID>>execute(s -> media.attach(owner, AttachmentTarget.POST,target,requested)))
                    .containsExactlyElementsOf(expected);
            assertThat(tx.<List<UUID>>execute(s -> media.attach(owner, AttachmentTarget.STORY,target,List.of(completed)))).isEmpty();
            assertThat(tx.<List<UUID>>execute(s -> media.attach(owner, AttachmentTarget.POST,UUID.randomUUID(),List.of(completed)))).isEmpty();
            assertThat(tx.execute(s -> assets.findLive(completed).orElseThrow()).getAttachedToType())
                    .isEqualTo(MediaAssetEntity.AttachmentType.POST);

            var pool = Executors.newFixedThreadPool(2);
            var gate = new CountDownLatch(1);
            UUID race = ids.get("race"), one = UUID.randomUUID(), two = UUID.randomUUID();
            try {
                var a = pool.submit(() -> { gate.await(); return tx.execute(s -> media.attach(owner, AttachmentTarget.POST,one,List.of(race))); });
                var b = pool.submit(() -> { gate.await(); return tx.execute(s -> media.attach(owner, AttachmentTarget.POST,two,List.of(race))); });
                gate.countDown();
                var first = a.get(20, TimeUnit.SECONDS);
                var second = b.get(20, TimeUnit.SECONDS);
                assertThat(first.size() + second.size()).isEqualTo(1);
                assertThat(tx.execute(s -> assets.findLive(race).orElseThrow()).getAttachedToId())
                        .isEqualTo(first.isEmpty() ? two : one);
            } finally {
                pool.shutdownNow();
            }
        } finally {
            var jdbc = new JdbcTemplate(ds);
            jdbc.update("DELETE FROM media_upload_ticket WHERE id=? AND owner_id=?",ticketId,owner);
            ids.values().forEach(id -> jdbc.update("DELETE FROM media_asset WHERE id=? AND owner_id=?",id,owner));
        }
    }
}
