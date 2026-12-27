package com.nexora.media.domain;

import com.nexora.media.infrastructure.MediaAssetRepository;
import com.nexora.media.infrastructure.MediaVariantRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.outbound.MalwareScanner;
import com.nexora.platform.storage.ObjectStoragePort;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.stream.Stream;

/**
 * Turns an uploaded video into an HLS ladder and a poster.
 *
 * <h2>Why not inside {@code MediaProcessingWorker}</h2>
 * A transcode takes minutes, and every {@code @Scheduled} method in this process shares one scheduler thread — so a
 * video processed inline would stall the outbox drain, notification delivery and every other job behind it. The
 * scheduled method here only claims; the work runs on this worker's own bounded executor. The image claim excludes
 * videos, so neither pipeline waits on the other.
 *
 * <h2>Transactions</h2>
 * Nothing heavy happens inside one. The claim is a short transaction that stamps the lease
 * ({@code processing_started_at}, V1028); the transcode runs with no connection held; the result (variants, probe,
 * READY) is written in a second short transaction. A worker that dies mid-transcode leaves the asset PROCESSING with
 * a stale lease, and the next claim after {@link VideoProperties#lease()} picks it up again — the attempt was already
 * counted at claim time, so a video that reliably crashes ffmpeg stops being retried after five tries.
 */
@Component
@ConditionalOnProperty(name = "nexora.media.processing.enabled", matchIfMissing = true)
public class VideoProcessingWorker {

    private static final Logger log = LoggerFactory.getLogger(VideoProcessingWorker.class);
    private static final int MAX_ATTEMPTS = 5;

    private final MediaAssetRepository assets;
    private final MediaVariantRepository variants;
    private final ObjectStoragePort storage;
    private final VideoTranscoder transcoder;
    private final ImageProcessor images;
    private final MalwareScanner scanner;
    private final VideoProperties video;
    private final NexoraProperties.Storage storageConfig;
    /** Limits with runtime overrides applied; read through {@link #limits()} at the point of use. */
    private final com.nexora.platform.config.EffectiveLimits effectiveLimits;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;
    private final ThreadPoolExecutor executor;
    private final Set<UUID> inFlight = ConcurrentHashMap.newKeySet();

    public VideoProcessingWorker(MediaAssetRepository assets, MediaVariantRepository variants,
                                 ObjectStoragePort storage, VideoTranscoder transcoder, ImageProcessor images,
                                 MalwareScanner scanner, VideoProperties video, NexoraProperties properties,
                          com.nexora.platform.config.EffectiveLimits effectiveLimits,
                                 PlatformTransactionManager transactions, Clock clock,
                                 ObjectProvider<MeterRegistry> meters) {
        this.assets = assets;
        this.variants = variants;
        this.storage = storage;
        this.transcoder = transcoder;
        this.images = images;
        this.scanner = scanner;
        this.video = video;
        this.storageConfig = properties.storage();
        this.effectiveLimits = effectiveLimits;
        this.clock = clock;
        this.meters = meters;
        this.transaction = new TransactionTemplate(transactions);
        this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.executor = (ThreadPoolExecutor) Executors.newFixedThreadPool(video.concurrency(), runnable -> {
            Thread thread = new Thread(runnable, "nexora-video");
            thread.setDaemon(true);
            return thread;
        });
    }

    @Scheduled(fixedDelayString = "${nexora.media.video.poll-interval-ms:3000}",
            initialDelayString = "${nexora.media.processing.initial-delay-ms:8000}")
    public void poll() {
        if (!transcoder.available()) {
            return;
        }
        int free = video.concurrency() - inFlight.size();
        if (free <= 0) {
            return;
        }
        try {
            List<UUID> claimed = transaction.execute(status -> {
                Instant now = clock.instant();
                List<MediaAssetEntity> batch = assets.claimVideosForProcessing(MAX_ATTEMPTS,
                        now.minus(video.lease()), Limit.of(free));
                return batch.stream()
                        .filter(asset -> !inFlight.contains(asset.getId()))
                        .peek(asset -> asset.markProcessing(now))
                        .map(MediaAssetEntity::getId)
                        .toList();
            });
            for (UUID id : claimed == null ? List.<UUID>of() : claimed) {
                inFlight.add(id);
                executor.execute(() -> {
                    try {
                        processOne(id);
                    } finally {
                        inFlight.remove(id);
                    }
                });
            }
        } catch (RuntimeException e) {
            log.error("Video claim pass failed", e);
        }
    }

    private record Job(UUID assetId, UUID ownerId, String storageKey, String contentType) {
    }

    void processOne(UUID assetId) {
        Instant startedAt = clock.instant();
        Job job = transaction.execute(status -> assets.findLive(assetId)
                .filter(asset -> asset.getStatus() == MediaAssetEntity.Status.PROCESSING)
                .map(asset -> new Job(asset.getId(), asset.getOwnerId(), asset.getStorageKey(),
                        asset.getContentType()))
                .orElse(null));
        if (job == null) {
            return;
        }
        Path workDir = null;
        try {
            workDir = Files.createTempDirectory("nexora-video-");
            Result result = transcode(job, workDir);
            if (result != null) {
                persist(job, result);
                count("ok");
            }
        } catch (VideoTranscoder.UnsupportedVideoException e) {
            finish(assetId, asset -> asset.markRejected(e.reason()));
            log.info("Video {} rejected: {} ({})", assetId, e.reason(), e.getMessage());
            count("rejected");
        } catch (Exception e) {
            finish(assetId, asset -> asset.markFailed(e.getClass().getSimpleName() + ": " + e.getMessage()));
            log.warn("Video {} processing failed: {}", assetId, e.toString());
            count("failed");
        } finally {
            deleteRecursively(workDir);
            MeterRegistry registry = meters.getIfAvailable();
            if (registry != null) {
                registry.timer("nexora.media.video.duration").record(Duration.between(startedAt, clock.instant()));
            }
        }
    }

    private record Result(VideoTranscoder.Probe probe, List<VideoTranscoder.EncodedRung> rungs, Path poster,
                          int posterWidth, int posterHeight, byte[] sha256, String placeholder,
                          MalwareScanner.Verdict verdict) {
    }

    private Result transcode(Job job, Path workDir) throws IOException {
        String uploads = storageConfig.uploadsBucket();
        Path original = workDir.resolve("original");
        storage.downloadForProcessing(uploads, job.storageKey(), original, limits().maxVideoBytes());

        // Scanned before any parser runs over the bytes, as for images.
        MalwareScanner.Verdict verdict = scanner.scan(uploads, job.storageKey());
        if (verdict == MalwareScanner.Verdict.INFECTED) {
            finish(job.assetId(), asset -> {
                asset.recordScan(verdict, clock.instant());
                asset.markRejected("MALWARE_DETECTED");
            });
            storage.delete(uploads, job.storageKey());
            log.warn("Video {} rejected: malware detected", job.assetId());
            count("rejected");
            return null;
        }
        if (verdict.isRetryable()) {
            finish(job.assetId(), asset -> {
                asset.recordScan(verdict, clock.instant());
                asset.markFailed("SCANNER_UNAVAILABLE");
            });
            return null;
        }

        VideoTranscoder.Probe probe = transcoder.probe(original, job.contentType());
        if (probe.durationMs() > limits().maxVideoSeconds() * 1000L) {
            throw new VideoTranscoder.UnsupportedVideoException("VIDEO_TOO_LONG",
                    "longer than " + limits().maxVideoSeconds() + "s");
        }

        List<VideoTranscoder.EncodedRung> rungs = transcoder.encodeLadder(original, job.contentType(), probe,
                workDir.resolve("out"));
        Path poster = transcoder.poster(original, job.contentType(), probe, workDir);
        byte[] posterBytes = Files.readAllBytes(poster);
        ImageProcessor.Probe posterProbe = images.probe(posterBytes, "image/jpeg");
        String placeholder = images.placeholder(posterBytes);
        return new Result(probe, rungs, poster, posterProbe.width(), posterProbe.height(), sha256(original),
                placeholder, verdict);
    }

    /**
     * Uploads the outputs, then records them in one short transaction. Objects first: a crash in between leaves
     * orphaned objects under the asset's prefix (removed with the asset), never a READY row with nothing behind it.
     */
    private void persist(Job job, Result result) throws IOException {
        String media = storageConfig.mediaBucket();
        String prefix = "%s/%s/".formatted(job.ownerId(), job.assetId());
        String posterKey = prefix + "poster.jpg";
        storage.putDerivedFile(media, posterKey, result.poster(), "image/jpeg");

        record Uploaded(VideoTranscoder.EncodedRung rung, String playlistKey) {
        }
        List<Uploaded> uploaded = new java.util.ArrayList<>();
        for (VideoTranscoder.EncodedRung rung : result.rungs()) {
            String rungPrefix = prefix + "hls/" + rung.rung().height() + "/";
            try (Stream<Path> files = Files.list(rung.directory())) {
                for (Path file : files.sorted().toList()) {
                    String name = file.getFileName().toString();
                    String type = name.endsWith(".m3u8") ? HlsService.PLAYLIST_TYPE : "video/mp2t";
                    storage.putDerivedFile(media, rungPrefix + name, file, type);
                }
            }
            uploaded.add(new Uploaded(rung, rungPrefix + "index.m3u8"));
        }

        Instant now = clock.instant();
        transaction.executeWithoutResult(status -> assets.findLive(job.assetId()).ifPresent(asset -> {
            if (asset.getStatus() != MediaAssetEntity.Status.PROCESSING) {
                return;
            }
            variants.deleteByAssetId(job.assetId());
            variants.save(new MediaVariantEntity(Uuid7.generate(), job.assetId(), MediaVariantEntity.Variant.POSTER,
                    posterKey, "image/jpeg", sizeOf(result.poster()), result.posterWidth(), result.posterHeight(),
                    now));
            for (Uploaded entry : uploaded) {
                VideoTranscoder.EncodedRung rung = entry.rung();
                variants.save(new MediaVariantEntity(Uuid7.generate(), job.assetId(),
                        MediaVariantEntity.Variant.valueOf("HLS_" + rung.rung().height()), entry.playlistKey(),
                        HlsService.PLAYLIST_TYPE, rung.bytes(), rung.width(), rung.height(),
                        rung.rung().videoKbps(), rung.codecs(), now));
            }
            asset.recordScan(result.verdict(), now);
            asset.recordProbe(result.probe().width(), result.probe().height(), result.probe().durationMs(),
                    result.sha256(), result.placeholder());
            asset.markReady(now);
            assets.save(asset);
        }));

        // The raw upload stops existing once every rendition is our own encode.
        storage.delete(storageConfig.uploadsBucket(), job.storageKey());
        log.info("Video {} ready: {}x{} {}ms, rungs {}", job.assetId(), result.probe().width(),
                result.probe().height(), result.probe().durationMs(),
                result.rungs().stream().map(r -> r.rung().height() + "p").toList());
    }

    private void finish(UUID assetId, java.util.function.Consumer<MediaAssetEntity> change) {
        transaction.executeWithoutResult(status -> assets.findLive(assetId).ifPresent(asset -> {
            change.accept(asset);
            assets.save(asset);
        }));
    }

    private static long sizeOf(Path file) {
        try {
            return Files.size(file);
        } catch (IOException e) {
            return 0;
        }
    }

    private static byte[] sha256(Path file) throws IOException {
        try (InputStream in = new DigestInputStream(Files.newInputStream(file),
                MessageDigest.getInstance("SHA-256"))) {
            in.transferTo(java.io.OutputStream.nullOutputStream());
            return ((DigestInputStream) in).getMessageDigest().digest();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static void deleteRecursively(Path root) {
        if (root == null) {
            return;
        }
        try (Stream<Path> walk = Files.walk(root)) {
            walk.sorted(Comparator.reverseOrder()).forEach(path -> {
                try {
                    Files.deleteIfExists(path);
                } catch (IOException ignored) {
                    // Temp space; the OS reclaims it.
                }
            });
        } catch (IOException ignored) {
            // Already gone.
        }
    }

    private void count(String outcome) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter("nexora.media.video.processed", "outcome", outcome).increment();
        }
    }

    @PreDestroy
    void shutdown() {
        executor.shutdownNow();
    }

    /** For diagnostics and tests. */
    int inFlightCount() {
        return inFlight.size();
    }

    /** The limits in effect now, runtime overrides applied ({@code PUT /api/v1/admin/config}). */
    private NexoraProperties.Limits limits() {
        return effectiveLimits.current();
    }
}
