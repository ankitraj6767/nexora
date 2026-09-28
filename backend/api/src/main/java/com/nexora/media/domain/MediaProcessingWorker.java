package com.nexora.media.domain;

import com.nexora.media.infrastructure.MediaAssetRepository;
import com.nexora.media.infrastructure.MediaVariantRepository;
import com.nexora.media.infrastructure.UploadTicketRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.outbound.MalwareScanner;
import com.nexora.platform.storage.ObjectStoragePort;
import io.micrometer.core.instrument.MeterRegistry;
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

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;

/**
 * Turns an uploaded object into a servable asset.
 *
 * <pre>
 * UPLOADED
 *   → probe header          (refuse a decompression bomb before decoding it)
 *   → malware scan          (fail closed on UNAVAILABLE: retry, do not decide)
 *   → decode + hash
 *   → derive renditions
 *   → write renditions to the media bucket
 *   → READY, and the uploads-bucket original is deleted
 * </pre>
 *
 * <h2>Order matters and is not arbitrary</h2>
 * The header probe comes before the decode so a 12 GiB-when-decoded PNG never allocates. The scan comes
 * before the decode too, because decoding is the step that runs a parser over hostile bytes — scanning after
 * it would be scanning something we had already handed to ImageIO. And promotion to the media bucket comes
 * last, because the media bucket is CDN-backed: an object there is one cache fill away from being public, so
 * nothing unvalidated may be written to it even briefly.
 *
 * <h2>Idempotence</h2>
 * Every pass deletes the asset's existing variants before writing new ones. Without that, a retry after a
 * partial failure violates the {@code (asset_id, variant, content_type)} unique constraint and converts a
 * transient failure into a permanent one — the retry itself becomes the bug.
 *
 * <h2>Where this runs</h2>
 * In the API process today, for the same reason {@code OutboxDrainWorker} does: {@code workers} is a
 * deployable with no work in it yet. Claiming with {@code SKIP_LOCKED} means moving it later is a
 * configuration change and not a migration, and running both at once is safe rather than harmful.
 */
@Component
@ConditionalOnProperty(name = "nexora.media.processing.enabled", matchIfMissing = true)
public class MediaProcessingWorker {

    private static final Logger log = LoggerFactory.getLogger(MediaProcessingWorker.class);

    /**
     * Assets per pass.
     *
     * <p>Small, because each one decodes an image and holds it in heap. A batch of 100 large photos is a
     * gigabyte of transient allocation and a garbage-collection pause that shows up as API latency, since this
     * currently shares a JVM with the API.
     */
    private static final int BATCH_SIZE = 8;

    /** Attempts before an asset stops being retried, matching the outbox worker's reasoning. */
    private static final int MAX_ATTEMPTS = 5;

    /** An asset with no attachment after this long is abandoned composer state. */
    private static final Duration ORPHAN_AGE = Duration.ofHours(24);

    private final MediaAssetRepository assets;
    private final MediaVariantRepository variants;
    private final UploadTicketRepository tickets;
    private final ObjectStoragePort storage;
    private final ImageProcessor images;
    private final MalwareScanner scanner;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final NexoraProperties.Storage storageConfig;
    /** Limits with runtime overrides applied; read through {@link #limits()} at the point of use. */
    private final com.nexora.platform.config.EffectiveLimits effectiveLimits;
    private final ObjectProvider<MeterRegistry> meters;
    private final FileAssetVerifier files;
    private final com.nexora.media.api.AttachmentLimits attachmentLimits;
    private final CaptionProperties captionConfig;

    public MediaProcessingWorker(MediaAssetRepository assets,
                                 MediaVariantRepository variants,
                                 UploadTicketRepository tickets,
                                 ObjectStoragePort storage,
                                 ImageProcessor images,
                                 MalwareScanner scanner,
                                 PlatformTransactionManager transactions,
                                 Clock clock,
                                 NexoraProperties properties,
                          com.nexora.platform.config.EffectiveLimits effectiveLimits,
                                 ObjectProvider<MeterRegistry> meters,
                                 FileAssetVerifier files,
                                 com.nexora.media.api.AttachmentLimits attachmentLimits,
                                 CaptionProperties captionConfig) {
        this.captionConfig = captionConfig;
        this.files = files;
        this.attachmentLimits = attachmentLimits;
        this.assets = assets;
        this.variants = variants;
        this.tickets = tickets;
        this.storage = storage;
        this.images = images;
        this.scanner = scanner;
        this.clock = clock;
        this.storageConfig = properties.storage();
        this.effectiveLimits = effectiveLimits;
        this.meters = meters;

        this.transaction = new TransactionTemplate(transactions);
        this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);

        log.info("Media processing worker active (scanner configured: {})", scanner.isConfigured());
    }

    /**
     * One processing pass.
     *
     * <p>{@code fixedDelay}, not {@code fixedRate}: a pass that outruns the interval must not have the next
     * one start on top of it, or a backlog of large images produces overlapping passes contending for the
     * same rows.
     */
    @Scheduled(fixedDelayString = "${nexora.media.processing.interval-ms:2000}",
            initialDelayString = "${nexora.media.processing.initial-delay-ms:8000}")
    public void process() {
        try {
            List<AssetRef> claimed = claim();
            for (AssetRef ref : claimed) {
                processOne(ref.assetId());
            }
        } catch (RuntimeException e) {
            // Never let the scheduler thread die: a dead scheduled method is silent, and the symptom would
            // be "images stopped appearing" noticed days later by a user rather than by us.
            log.error("Media processing pass failed", e);
        }
    }

    /**
     * Claims a batch and moves it to {@code PROCESSING} in one short transaction.
     *
     * <p>Separate from the work itself on purpose. Holding the row lock for the length of a decode would mean
     * a second worker instance finds nothing to do and adds no throughput, and a long-running transaction
     * pins the oldest snapshot the database has to keep — which on PostgreSQL delays vacuum for every table.
     */
    private List<AssetRef> claim() {
        List<AssetRef> refs = transaction.execute(status -> {
            List<MediaAssetEntity> batch = assets.claimForProcessing(MAX_ATTEMPTS, Limit.of(BATCH_SIZE));
            for (MediaAssetEntity asset : batch) {
                // Increments the attempt counter as part of claiming, so a worker killed mid-decode still
                // consumed an attempt. See MediaAssetEntity#markProcessing.
                asset.markProcessing();
            }
            return batch.stream().map(asset -> new AssetRef(asset.getId())).toList();
        });
        return refs == null ? List.of() : refs;
    }

    private void processOne(java.util.UUID assetId) {
        Instant startedAt = clock.instant();
        try {
            transaction.executeWithoutResult(status -> runPipeline(assetId));
            count("nexora.media.processed", "ok");
        } catch (FileAssetVerifier.RejectedFileException e) {
            transaction.executeWithoutResult(status ->
                    assets.findLive(assetId).ifPresent(asset -> {
                        asset.markRejected(e.reason());
                        assets.save(asset);
                    }));
            log.info("Asset {} rejected: {} ({})", assetId, e.reason(), e.getMessage());
            count("nexora.media.processed", "rejected");
        } catch (ImageProcessor.UnsupportedImageException e) {
            // A policy refusal, not a failure. Terminal, and the reason is a stable code the client maps to
            // copy. Recorded in its own transaction so it survives even though the pipeline's rolled back.
            transaction.executeWithoutResult(status ->
                    assets.findLive(assetId).ifPresent(asset -> {
                        asset.markRejected(e.reason());
                        assets.save(asset);
                    }));
            log.info("Asset {} rejected: {} ({})", assetId, e.reason(), e.getMessage());
            count("nexora.media.processed", "rejected");
        } catch (RuntimeException e) {
            transaction.executeWithoutResult(status ->
                    assets.findLive(assetId).ifPresent(asset -> {
                        asset.markFailed(e.getClass().getSimpleName() + ": " + e.getMessage());
                        assets.save(asset);
                    }));
            log.warn("Asset {} processing failed: {}", assetId, e.toString());
            count("nexora.media.processed", "failed");
        } finally {
            MeterRegistry registry = meters.getIfAvailable();
            if (registry != null) {
                registry.timer("nexora.media.processing.duration")
                        .record(Duration.between(startedAt, clock.instant()));
            }
        }
    }

    /**
     * The pipeline itself, inside one transaction.
     *
     * <p>Storage writes happen inside a database transaction, which is normally a smell. It is deliberate
     * here: the alternative orderings are worse. Writing renditions after commit means a crash leaves an asset
     * marked {@code READY} with no objects behind it — a permanently broken image with no record that anything
     * went wrong. This way a crash leaves orphaned objects in the media bucket instead, which the reaper
     * cleans up and which nothing references in the meantime. Orphaned bytes are a cost problem; a
     * {@code READY} asset with no bytes is a correctness one.
     */
    private void runPipeline(java.util.UUID assetId) {
        MediaAssetEntity asset = assets.findLive(assetId).orElse(null);
        if (asset == null || asset.getStatus().isTerminal()) {
            return;
        }

        if (asset.getKind() == MediaAssetEntity.Kind.VIDEO) {
            // Unreachable: the image claim excludes video, which VideoProcessingWorker owns. Kept as the safe
            // answer if that ever changes: refuse rather than decode a video as an image.
            asset.markRejected("VIDEO_NOT_SUPPORTED");
            assets.save(asset);
            return;
        }

        if (asset.getKind() == MediaAssetEntity.Kind.AUDIO || asset.getKind() == MediaAssetEntity.Kind.DOCUMENT) {
            runFilePipeline(asset);
            return;
        }

        if (asset.getKind() == MediaAssetEntity.Kind.CAPTION) {
            runCaptionPipeline(asset);
            return;
        }

        String uploadsBucket = storageConfig.uploadsBucket();
        String mediaBucket = storageConfig.mediaBucket();

        // Bounded by the configured image ceiling, which completion already verified the object against.
        byte[] original = storage.getBoundedForProcessing(
                uploadsBucket, asset.getStorageKey(), limits().maxImageBytes());

        // Header first. A decompression bomb must be refused before anything allocates for its pixels.
        ImageProcessor.Probe probe = images.probe(original, asset.getContentType());

        // Then the scan, before the decode: decoding is the step that runs a parser over hostile bytes, so
        // scanning afterwards would be scanning something we had already trusted.
        MalwareScanner.Verdict verdict = scanner.scan(uploadsBucket, asset.getStorageKey());
        asset.recordScan(verdict, clock.instant());
        if (verdict == MalwareScanner.Verdict.INFECTED) {
            asset.markRejected("MALWARE_DETECTED");
            assets.save(asset);
            storage.delete(uploadsBucket, asset.getStorageKey());
            log.warn("Asset {} rejected: malware detected", assetId);
            return;
        }
        if (verdict.isRetryable()) {
            // The absence of an answer is not an answer. Leave it PROCESSING and come back — promoting would
            // make a scanner outage into a delivery mechanism, and rejecting would delete a user's photo
            // because a sidecar restarted.
            asset.markFailed("SCANNER_UNAVAILABLE");
            assets.save(asset);
            log.info("Asset {} deferred: scanner unavailable", assetId);
            return;
        }

        byte[] sha256 = sha256(original);
        String placeholder = images.placeholder(original);
        asset.recordProbe(probe.width(), probe.height(), null, sha256, placeholder);

        // Idempotence: a retry must replace, not append, or the unique constraint turns a transient failure
        // into a permanent one.
        variants.deleteByAssetId(assetId);

        List<ImageProcessor.Rendition> renditions = images.deriveRenditions(original, probe);
        Instant now = clock.instant();
        for (ImageProcessor.Rendition rendition : renditions) {
            String key = variantKey(asset, rendition);
            storage.putDerived(mediaBucket, key, rendition.bytes(), rendition.contentType());
            variants.save(new MediaVariantEntity(
                    Uuid7.generate(),
                    assetId,
                    rendition.variant(),
                    key,
                    rendition.contentType(),
                    (long) rendition.bytes().length,
                    rendition.width(),
                    rendition.height(),
                    now));
        }

        asset.markReady(now);
        assets.save(asset);

        // The uploads-bucket copy has served its purpose. Deleting it is the point at which the raw,
        // client-supplied bytes stop existing anywhere in the system — every rendition is our own encode.
        storage.delete(uploadsBucket, asset.getStorageKey());

        log.info("Asset {} ready: {}x{} {}, {} rendition(s), scan={}",
                assetId, probe.width(), probe.height(), probe.formatName(),
                renditions.size(), verdict);
    }

    /**
     * Voice notes and documents: scan, verify, measure, promote the original.
     *
     * <p>The same order as for images and for the same reason — the scan runs before any parser (here, ffprobe)
     * touches the bytes. There is no re-encode: a voice note or a PDF is served as the file that was sent, which
     * is exactly why the verification step is not optional. What is promoted is the scanned, sniffed original,
     * copied into the media bucket under our own key and content type; the client-supplied upload is then
     * deleted, as for every other kind.
     */
    private void runFilePipeline(MediaAssetEntity asset) {
        String uploadsBucket = storageConfig.uploadsBucket();
        long ceiling = asset.getKind() == MediaAssetEntity.Kind.AUDIO
                ? attachmentLimits.maxAudioBytes()
                : attachmentLimits.maxDocumentBytes();
        byte[] original = storage.getBoundedForProcessing(uploadsBucket, asset.getStorageKey(), ceiling);

        MalwareScanner.Verdict verdict = scanner.scan(uploadsBucket, asset.getStorageKey());
        asset.recordScan(verdict, clock.instant());
        if (verdict == MalwareScanner.Verdict.INFECTED) {
            asset.markRejected("MALWARE_DETECTED");
            assets.save(asset);
            storage.delete(uploadsBucket, asset.getStorageKey());
            log.warn("Asset {} rejected: malware detected", asset.getId());
            return;
        }
        if (verdict.isRetryable()) {
            asset.markFailed("SCANNER_UNAVAILABLE");
            assets.save(asset);
            log.info("Asset {} deferred: scanner unavailable", asset.getId());
            return;
        }

        Integer durationMs = null;
        if (asset.getKind() == MediaAssetEntity.Kind.AUDIO) {
            durationMs = files.verifyAudio(original, asset.getContentType(), attachmentLimits.maxAudioSeconds());
        } else {
            files.verifyDocument(original, asset.getContentType());
        }
        asset.recordProbe(null, null, durationMs, sha256(original), null);

        variants.deleteByAssetId(asset.getId());
        Instant now = clock.instant();
        String key = "%s/%s/original.%s".formatted(asset.getOwnerId(), asset.getId(),
                MediaService.extensionFor(asset.getContentType()));
        storage.putDerived(storageConfig.mediaBucket(), key, original, asset.getContentType());
        variants.save(new MediaVariantEntity(Uuid7.generate(), asset.getId(), MediaVariantEntity.Variant.ORIGINAL,
                key, asset.getContentType(), (long) original.length, null, null, now));

        asset.markReady(now);
        assets.save(asset);
        storage.delete(uploadsBucket, asset.getStorageKey());
        log.info("Asset {} ready: {} {} bytes, duration={}ms, scan={}", asset.getId(), asset.getKind(),
                original.length, durationMs, verdict);
    }

    /**
     * Caption tracks: scan, parse strictly, promote <b>our</b> serialisation.
     *
     * <p>Unlike voice notes and documents, the upload is never what gets served. {@link WebVttParser} refuses anything
     * malformed and reduces the rest to timings and plain text, and the file written to the media bucket is its
     * {@code serialize()} output — so markup, styles and cue settings in the upload cannot reach a player. A refusal is
     * terminal ({@code REJECTED}, {@code CAPTION_<reason>}): the same bytes will fail the same way every time.
     */
    private void runCaptionPipeline(MediaAssetEntity asset) {
        String uploadsBucket = storageConfig.uploadsBucket();
        byte[] original = storage.getBoundedForProcessing(uploadsBucket, asset.getStorageKey(),
                captionConfig.maxBytes());

        MalwareScanner.Verdict verdict = scanner.scan(uploadsBucket, asset.getStorageKey());
        asset.recordScan(verdict, clock.instant());
        if (verdict == MalwareScanner.Verdict.INFECTED) {
            asset.markRejected("MALWARE_DETECTED");
            assets.save(asset);
            storage.delete(uploadsBucket, asset.getStorageKey());
            log.warn("Asset {} rejected: malware detected", asset.getId());
            return;
        }
        if (verdict.isRetryable()) {
            asset.markFailed("SCANNER_UNAVAILABLE");
            assets.save(asset);
            log.info("Asset {} deferred: scanner unavailable", asset.getId());
            return;
        }

        WebVttParser.Track track;
        try {
            track = WebVttParser.parse(original, captionConfig.maxCues(), captionConfig.maxCueChars());
        } catch (WebVttParser.InvalidCaptionException e) {
            // Rethrown as the verifier's rejection so processOne records it in its own transaction, as for files.
            throw new FileAssetVerifier.RejectedFileException("CAPTION_" + e.reason(), e.getMessage());
        }
        byte[] sanitised = track.serialize().getBytes(java.nio.charset.StandardCharsets.UTF_8);
        long durationMs = Math.min(Integer.MAX_VALUE, track.durationMs());
        asset.recordProbe(null, null, (int) durationMs, sha256(sanitised), null);

        variants.deleteByAssetId(asset.getId());
        Instant now = clock.instant();
        String key = "%s/%s/captions.vtt".formatted(asset.getOwnerId(), asset.getId());
        storage.putDerived(storageConfig.mediaBucket(), key, sanitised, CaptionProperties.CONTENT_TYPE);
        variants.save(new MediaVariantEntity(Uuid7.generate(), asset.getId(), MediaVariantEntity.Variant.ORIGINAL,
                key, CaptionProperties.CONTENT_TYPE, (long) sanitised.length, null, null, now));

        asset.markReady(now);
        assets.save(asset);
        storage.delete(uploadsBucket, asset.getStorageKey());
        log.info("Asset {} ready: caption track, {} cue(s), {} bytes after sanitising, scan={}", asset.getId(),
                track.cues().size(), sanitised.length, verdict);
    }

    /**
     * Reaps assets nothing will ever reference, and sweeps tickets whose bytes never arrived.
     *
     * <p>Hourly rather than per-pass: an orphan costs storage, not correctness, and a reaper that runs
     * constantly would spend more on listing than it saves. The 24-hour grace period is long enough that a
     * composer left open overnight still publishes successfully in the morning.
     */
    @Scheduled(fixedDelayString = "${nexora.media.reaper.interval-ms:3600000}",
            initialDelayString = "${nexora.media.reaper.initial-delay-ms:120000}")
    public void reapOrphans() {
        try {
            Instant now = clock.instant();
            Instant cutoff = now.minus(ORPHAN_AGE);

            Integer reaped = transaction.execute(status -> {
                int count = 0;
                for (MediaAssetEntity asset : assets.findOrphans(cutoff, Limit.of(200))) {
                    asset.softDelete(now);
                    assets.save(asset);
                    // Storage cleanup is best-effort inside the same pass. A failure here leaves bytes to be
                    // caught on a later pass by prefix; it must not stop the row being marked.
                    try {
                        storage.delete(storageConfig.uploadsBucket(), asset.getStorageKey());
                        for (MediaVariantEntity variant : variants.findByAssetId(asset.getId())) {
                            storage.delete(storageConfig.mediaBucket(), variant.getStorageKey());
                        }
                        if (asset.getKind() == MediaAssetEntity.Kind.VIDEO) {
                            storage.deletePrefix(storageConfig.mediaBucket(),
                                    asset.getOwnerId() + "/" + asset.getId() + "/");
                        }
                    } catch (RuntimeException e) {
                        log.debug("Orphan {} objects not removed this pass: {}",
                                asset.getId(), e.getMessage());
                    }
                    count++;
                }
                tickets.deleteAll(tickets.findExpiredUnconsumed(now, Limit.of(500)));
                return count;
            });

            if (reaped != null && reaped > 0) {
                log.info("Reaped {} orphaned media asset(s)", reaped);
            }
        } catch (RuntimeException e) {
            log.error("Media orphan reaper pass failed", e);
        }
    }

    // ------------------------------------------------------------------ internals

    /**
     * The media-bucket key for a rendition.
     *
     * <p>Under the same owner prefix as the original, so account deletion remains a single prefix delete and
     * does not have to know the variant ladder.
     */
    private static String variantKey(MediaAssetEntity asset, ImageProcessor.Rendition rendition) {
        String extension = MediaService.extensionFor(rendition.contentType());
        return "%s/%s/%s.%s".formatted(
                asset.getOwnerId(),
                asset.getId(),
                rendition.variant().name().toLowerCase(java.util.Locale.ROOT),
                extension);
    }

    private static byte[] sha256(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is required by every JVM", e);
        }
    }

    private void count(String metric, String outcome) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter(metric, "outcome", outcome).increment();
        }
    }

    /**
     * The id of a claimed asset.
     *
     * <p>Ids rather than entities, because the claim transaction has committed and closed by the time the
     * work runs. Carrying detached entities across that boundary is how a stale write silently overwrites
     * another worker's progress.
     */
    private record AssetRef(java.util.UUID assetId) {
    }

    /** The limits in effect now, runtime overrides applied ({@code PUT /api/v1/admin/config}). */
    private NexoraProperties.Limits limits() {
        return effectiveLimits.current();
    }
}
