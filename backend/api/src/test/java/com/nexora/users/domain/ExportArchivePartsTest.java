package com.nexora.users.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.account.AccountExport;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.persistence.TableExporter;
import com.nexora.testing.InMemoryObjectStorage;
import com.nexora.testing.PropertiesFixture;
import com.nexora.users.api.ExportFileSink;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.ExportPartStore;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.transaction.PlatformTransactionManager;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Media originals and multi-part archives, against a fake object store.
 *
 * <p>The builder is exercised directly for the layout rules; the worker end to end for what reaches storage and the
 * request row. What this cannot check: S3's own streaming, and TableExporter's SQL — the fake storage stands in for
 * the first and a hand-written participant for the second.
 */
@DisplayName("export archive: files and parts")
class ExportArchivePartsTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");
    private static final ObjectMapper JSON = new ObjectMapper();

    @TempDir
    Path workDir;

    /** Every entry of a ZIP, by name. */
    private static Map<String, byte[]> unzip(byte[] zip) throws IOException {
        Map<String, byte[]> entries = new LinkedHashMap<>();
        try (ZipInputStream in = new ZipInputStream(new ByteArrayInputStream(zip))) {
            for (ZipEntry entry = in.getNextEntry(); entry != null; entry = in.getNextEntry()) {
                entries.put(entry.getName(), in.readAllBytes());
            }
        }
        return entries;
    }

    private static byte[] bytes(int size, int seed) {
        byte[] bytes = new byte[size];
        for (int i = 0; i < size; i++) {
            bytes[i] = (byte) (i * 31 + seed);
        }
        return bytes;
    }

    private static String sha256(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    @Nested
    @DisplayName("builder")
    class Builder {

        private final UUID request = Uuid7.generate();
        private final UUID user = Uuid7.generate();
        private final List<byte[]> zips = new ArrayList<>();

        private ExportArchiveBuilder builder(long maxPartBytes, long maxFileBytes) {
            return new ExportArchiveBuilder(workDir, request, user, "Nexora", NOW, 10_000_000, maxPartBytes,
                    maxFileBytes);
        }

        private ExportArchiveBuilder.Built build(ExportArchiveBuilder builder) {
            return builder.build(part -> {
                try {
                    zips.add(Files.readAllBytes(part.archive()));
                } catch (IOException e) {
                    throw new java.io.UncheckedIOException(e);
                }
            });
        }

        private ExportFileSink.FileSource writes(byte[] content) {
            return (target, max) -> {
                try {
                    Files.write(target, content);
                } catch (IOException e) {
                    throw new java.io.UncheckedIOException(e);
                }
            };
        }

        @Test
        @DisplayName("a single part keeps the old layout and adds files/ with a manifest mapping ids to files")
        void singlePart() throws Exception {
            ExportArchiveBuilder builder = builder(1_000_000, 10_000_000);
            builder.dataset("media_uploads", "Uploads", "rows").row(Map.of("id", "a1"));
            byte[] photo = bytes(500, 1);
            UUID asset = Uuid7.generate();
            builder.file("media", asset.toString(), asset + ".jpg", "image/jpeg", photo.length, writes(photo));

            ExportArchiveBuilder.Built built = build(builder);

            assertThat(built.parts()).hasSize(1);
            Map<String, byte[]> entries = unzip(zips.get(0));
            assertThat(entries.keySet()).containsExactly("README.txt", "index.html", "manifest.json",
                    "data/media_uploads.ndjson", "files/media/" + asset + ".jpg");
            assertThat(entries.get("files/media/" + asset + ".jpg")).isEqualTo(photo);

            JsonNode manifest = JSON.readTree(entries.get("manifest.json"));
            assertThat(manifest.get("part").asInt()).isEqualTo(1);
            assertThat(manifest.get("partCount").asInt()).isEqualTo(1);
            JsonNode file = manifest.get("files").get(0);
            assertThat(file.get("id").asText()).isEqualTo(asset.toString());
            assertThat(file.get("file").asText()).isEqualTo("files/media/" + asset + ".jpg");
            assertThat(file.get("sha256").asText()).isEqualTo(sha256(photo));
            assertThat(file.get("status").asText()).isEqualTo("included");
            assertThat(built.manifestSha256()).isEqualTo(
                    MessageDigest.getInstance("SHA-256").digest(entries.get("manifest.json")));
        }

        @Test
        @DisplayName("splits into numbered parts past the part size, each with its own manifest of what it holds")
        void splitsIntoParts() throws Exception {
            ExportArchiveBuilder builder = builder(1_000, 10_000_000);
            builder.dataset("media_uploads", "Uploads", "rows").row(Map.of("id", "a1"));
            List<UUID> assets = List.of(Uuid7.generate(), Uuid7.generate(), Uuid7.generate());
            for (int i = 0; i < assets.size(); i++) {
                builder.file("media", assets.get(i).toString(), assets.get(i) + ".png", "image/png", 600,
                        writes(bytes(600, i)));
            }

            ExportArchiveBuilder.Built built = build(builder);

            assertThat(built.parts()).extracting(ExportArchiveBuilder.BuiltPart::number).containsExactly(1, 2, 3);
            assertThat(built.parts()).allSatisfy(part -> assertThat(part.count()).isEqualTo(3));
            for (int i = 0; i < 3; i++) {
                Map<String, byte[]> entries = unzip(zips.get(i));
                JsonNode manifest = JSON.readTree(entries.get("manifest.json"));
                assertThat(manifest.get("part").asInt()).isEqualTo(i + 1);
                assertThat(manifest.get("partCount").asInt()).isEqualTo(3);
                assertThat(manifest.get("files")).hasSize(1);
                assertThat(manifest.get("files").get(0).get("id").asText()).isEqualTo(assets.get(i).toString());
                assertThat(entries).containsKey("files/media/" + assets.get(i) + ".png");
                assertThat(new String(entries.get("README.txt"), StandardCharsets.UTF_8))
                        .contains("Part:        " + (i + 1) + " of 3");
            }
            // Datasets travel in the first part only.
            assertThat(JSON.readTree(unzip(zips.get(0)).get("manifest.json")).get("datasets")).hasSize(1);
            assertThat(JSON.readTree(unzip(zips.get(1)).get("manifest.json")).get("datasets")).isEmpty();
            // Every part ZIP is deleted as soon as the consumer has it.
            assertThat(built.parts()).allSatisfy(part -> assertThat(part.archive()).doesNotExist());
        }

        @Test
        @DisplayName("a file larger than a part gets a part to itself rather than being split")
        void oversizeFileGetsItsOwnPart() {
            ExportArchiveBuilder builder = builder(1_000, 10_000_000);
            builder.file("media", "small", "small.jpg", "image/jpeg", 100, writes(bytes(100, 1)));
            builder.file("media", "big", "big.jpg", "image/jpeg", 5_000, writes(bytes(5_000, 2)));
            builder.file("media", "small2", "small2.jpg", "image/jpeg", 100, writes(bytes(100, 3)));

            assertThat(build(builder).parts()).hasSize(3);
        }

        @Test
        @DisplayName("an object that is gone is listed as unavailable and the export still completes")
        void missingObjectIsListed() throws Exception {
            ExportArchiveBuilder builder = builder(1_000_000, 10_000_000);
            builder.file("media", "gone", "gone.jpg", "image/jpeg", 10, (target, max) -> {
                throw new IllegalStateException("No such object");
            });

            build(builder);

            Map<String, byte[]> entries = unzip(zips.get(0));
            assertThat(entries).doesNotContainKey("files/media/gone.jpg");
            JsonNode file = JSON.readTree(entries.get("manifest.json")).get("files").get(0);
            assertThat(file.get("status").asText()).isEqualTo("unavailable");
        }

        @Test
        @DisplayName("refuses, at registration, an account whose files exceed the file ceiling")
        void refusesPastTheFileCeiling() {
            ExportArchiveBuilder builder = builder(1_000_000, 1_000);
            builder.file("media", "a", "a.jpg", "image/jpeg", 600, writes(bytes(1, 1)));
            assertThatThrownBy(() -> builder.file("media", "b", "b.jpg", "image/jpeg", 600, writes(bytes(1, 1))))
                    .isInstanceOf(ExportArchiveBuilder.ExportTooLargeException.class);
        }

        @Test
        @DisplayName("refuses a file name that could escape its folder")
        void refusesTraversal() {
            ExportArchiveBuilder builder = builder(1_000_000, 10_000_000);
            assertThatThrownBy(() -> builder.file("media", "x", "../x.jpg", "image/jpeg", 1, writes(new byte[1])))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> builder.file("media", "x", "a/b.jpg", "image/jpeg", 1, writes(new byte[1])))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Nested
    @DisplayName("worker")
    class Worker {

        private final InMemoryObjectStorage storage = new InMemoryObjectStorage();
        private final DataRequestRepository requests = Mockito.mock(DataRequestRepository.class);
        private final ExportPartStore parts = Mockito.mock(ExportPartStore.class);
        private final NexoraProperties properties = PropertiesFixture.defaults();
        private final String exports = properties.storage().exportsBucket();
        private final UUID user = Uuid7.generate();
        private final DataRequestEntity request = DataRequestEntity.export(Uuid7.generate(), user, NOW);

        /** Stands in for MediaAccountExport: one dataset, and each stored original registered as a file. */
        private AccountExport mediaLike(List<String> keys) {
            return new AccountExport() {
                @Override
                public String participantName() {
                    return "media";
                }

                @Override
                public int order() {
                    return ORDER_CONTENT;
                }

                @Override
                public Map<String, List<String>> disclosedColumns() {
                    return Map.of();
                }

                @Override
                public void export(UUID userId, Sink sink) {
                    sink.dataset("media_uploads", "Uploads", "rows").row(Map.of("count", keys.size()));
                    ExportFileSink files = (ExportFileSink) sink;
                    for (String key : keys) {
                        long size = storage.get("nexora-media", key).orElseThrow().length;
                        String id = key.substring(0, key.indexOf('/'));
                        files.file("media", id, id + ".jpg", "image/jpeg", size,
                                (target, max) -> storage.downloadForProcessing("nexora-media", key, target, max));
                    }
                }
            };
        }

        private DataExportWorker worker(AccountExport participant, long maxPartBytes) {
            when(requests.findByIdForUpdate(request.getId())).thenReturn(Optional.of(request));
            when(requests.findById(request.getId())).thenReturn(Optional.of(request));
            return new DataExportWorker(requests, List.of(participant), Mockito.mock(TableExporter.class), storage,
                    properties, Mockito.mock(PlatformTransactionManager.class), new SimpleMeterRegistry(),
                    Mockito.mock(DomainEventPublisher.class), Clock.fixed(NOW, ZoneOffset.UTC), parts,
                    maxPartBytes, 10L * 1024 * 1024 * 1024);
        }

        @Test
        @DisplayName("a small account is one part at the old key, recorded on the row and in the part table")
        void singlePartKeepsTheOldKey() throws Exception {
            String key = Uuid7.generate() + "/original.jpg";
            storage.put("nexora-media", key, bytes(2_000, 7));

            worker(mediaLike(List.of(key)), 1_048_576).process(request);

            String expected = user + "/" + request.getId() + "/export.zip";
            assertThat(request.getExportObjectKey()).isEqualTo(expected);
            assertThat(unzip(storage.get(exports, expected).orElseThrow()))
                    .containsKey("files/media/" + key.substring(0, key.indexOf('/')) + ".jpg");

            @SuppressWarnings("unchecked")
            ArgumentCaptor<List<ExportPartStore.StoredPart>> stored = ArgumentCaptor.forClass(List.class);
            verify(parts).replace(eq(request.getId()), stored.capture());
            assertThat(stored.getValue()).singleElement()
                    .satisfies(part -> assertThat(part.objectKey()).isEqualTo(expected));
            assertThat(request.getManifestHash()).isEqualTo(stored.getValue().get(0).manifestHash());
        }

        @Test
        @DisplayName("a large account is split into numbered parts, each uploaded under the request's prefix")
        void multiPart() throws Exception {
            List<String> keys = new ArrayList<>();
            for (int i = 0; i < 3; i++) {
                String key = Uuid7.generate() + "/original.jpg";
                storage.put("nexora-media", key, bytes(700 * 1024, i));
                keys.add(key);
            }

            worker(mediaLike(keys), 1_048_576).process(request);

            @SuppressWarnings("unchecked")
            ArgumentCaptor<List<ExportPartStore.StoredPart>> stored = ArgumentCaptor.forClass(List.class);
            verify(parts).replace(eq(request.getId()), stored.capture());
            assertThat(stored.getValue()).extracting(ExportPartStore.StoredPart::objectKey).containsExactly(
                    user + "/" + request.getId() + "/export-part-001.zip",
                    user + "/" + request.getId() + "/export-part-002.zip",
                    user + "/" + request.getId() + "/export-part-003.zip");
            assertThat(request.getExportObjectKey()).isEqualTo(stored.getValue().get(0).objectKey());
            for (int i = 0; i < 3; i++) {
                byte[] zip = storage.get(exports, stored.getValue().get(i).objectKey()).orElseThrow();
                JsonNode manifest = JSON.readTree(unzip(zip).get("manifest.json"));
                assertThat(manifest.get("part").asInt()).isEqualTo(i + 1);
                assertThat(manifest.get("partCount").asInt()).isEqualTo(3);
                assertThat(stored.getValue().get(i).byteSize()).isEqualTo(zip.length);
            }
            assertThat(request.getStatus()).isEqualTo(DataRequestEntity.Status.COMPLETED);
        }

        @Test
        @DisplayName("an account over the file ceiling is REJECTED with a reason, not retried and not truncated")
        void overTheFileCeilingIsRejected() {
            String key = Uuid7.generate() + "/original.jpg";
            storage.put("nexora-media", key, bytes(4_096, 1));
            when(requests.findByIdForUpdate(request.getId())).thenReturn(Optional.of(request));
            when(requests.findById(request.getId())).thenReturn(Optional.of(request));
            DataExportWorker worker = new DataExportWorker(requests, List.of(mediaLike(List.of(key))),
                    Mockito.mock(TableExporter.class), storage, properties,
                    Mockito.mock(PlatformTransactionManager.class), new SimpleMeterRegistry(),
                    Mockito.mock(DomainEventPublisher.class), Clock.fixed(NOW, ZoneOffset.UTC), parts,
                    1_048_576, 1_000);

            worker.process(request);

            assertThat(request.getStatus()).isEqualTo(DataRequestEntity.Status.REJECTED);
            assertThat(request.getExportObjectKey()).isNull();
            assertThat(storage.keys()).noneMatch(k -> k.startsWith(exports + "/"));
        }

        @Test
        @DisplayName("cancelled stale queue entry never reads content or writes an archive")
        void cancelledQueueEntryNeverBuilds() {
            String key = Uuid7.generate() + "/original.jpg";
            storage.put("nexora-media", key, bytes(2_000, 9));
            var stale = DataRequestEntity.export(request.getId(), user, NOW);
            request.cancel();
            var participant = Mockito.mock(AccountExport.class);
            worker(participant, 1_048_576).process(stale);
            assertThat(request.getStatus()).isEqualTo(DataRequestEntity.Status.CANCELLED);
            assertThat(request.getExportObjectKey()).isNull();
            assertThat(storage.keys()).noneMatch(k -> k.startsWith(exports + "/"));
            verify(participant, Mockito.never()).export(Mockito.any(), Mockito.any());
            Mockito.verifyNoInteractions(parts);
        }

        @Test
        @DisplayName("expiry deletes every part, then forgets them")
        void expiryDeletesEveryPart() {
            String p1 = user + "/" + request.getId() + "/export-part-001.zip";
            String p2 = user + "/" + request.getId() + "/export-part-002.zip";
            storage.put(exports, p1, new byte[1]);
            storage.put(exports, p2, new byte[1]);
            request.recordExport(p1, new byte[32], NOW.minusSeconds(1));
            when(requests.findExpiredExports(any(), any())).thenReturn(List.of(request));
            when(parts.list(request.getId())).thenReturn(List.of(
                    new ExportPartStore.StoredPart(1, p1, new byte[32], 1),
                    new ExportPartStore.StoredPart(2, p2, new byte[32], 1)));

            worker(mediaLike(List.of()), 1_048_576).deleteExpiredArchives();

            assertThat(storage.exists(exports, p1)).isFalse();
            assertThat(storage.exists(exports, p2)).isFalse();
            verify(parts).deleteFor(request.getId());
        }
    }
}
