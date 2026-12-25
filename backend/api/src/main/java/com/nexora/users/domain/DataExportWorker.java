package com.nexora.users.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.persistence.TableExporter;
import com.nexora.users.api.DataExportEvents;
import com.nexora.platform.storage.ObjectStoragePort;
import com.nexora.platform.account.AccountExport;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.ExportPartStore;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Stream;

/**
 * Produces the archives that {@code AccountLifecycleService#requestExport} promises.
 *
 * <h2>Why this class is a defect fix and not a feature</h2>
 * {@code requestExport} has recorded a row and returned since the day it was written, {@code findDueExports} and
 * {@code findExpiredExports} were both written and called by nothing, and {@code AccountLifecycleService}'s class
 * comment named this class as the thing that does the work. So the product had a subject-access endpoint that
 * accepted a request, answered {@code 202}, showed the person a queued row, and produced nothing — forever. That
 * is worse than not having the endpoint: a right that appears to work is one nobody escalates.
 *
 * <h2>One read-only transaction for the whole archive</h2>
 * Every participant runs inside one transaction, for two reasons. {@code TableExporter} streams with a fetch size,
 * which PostgreSQL only honours with autocommit off — outside a transaction the driver quietly buffers an entire
 * message history. And a single transaction keeps the datasets roughly consistent with each other, so a post does
 * not appear in {@code posts} and vanish from {@code media}.
 *
 * <p>"Roughly" is the honest word. The isolation level is the default {@code READ COMMITTED}, so each statement
 * gets its own snapshot and somebody posting while their export runs may land in one file and not another. That is
 * a cosmetic inconsistency in a file describing a moment, and buying strict consistency with {@code SERIALIZABLE}
 * would mean an export of an active account can abort and retry — trading a real failure for a theoretical
 * tidiness.
 *
 * <h2>A failed export is recorded as failed, with a reason the person can read</h2>
 * Not left {@code IN_PROGRESS} silently, and not retried forever. {@link #resumeStalledExports()} exists because a
 * crashed pod must not strand a request, but an export that fails on its own terms — an account over the size
 * ceiling, a participant declaring a column that no longer exists — sets {@code failureReason}, which
 * {@code GET /api/v1/users/me/data-requests} already returns. Somebody who can see why it failed asks a useful
 * question; somebody looking at a permanently spinning row asks the same question every week.
 *
 * <h2>The archive expires and this worker is what makes that true</h2>
 * A complete copy of an account is the most sensitive object the platform holds about a person, so it is kept for
 * seven days. {@link #deleteExpiredArchives()} deletes the object <em>and</em> clears the key. Doing only the
 * first would leave a row claiming a download that 404s; doing only the second would leave the archive in the
 * bucket with nothing pointing at it, which is the worse of the two — an orphaned copy of somebody's account that
 * no retention job will ever find again.
 */
@Component
@ConditionalOnProperty(name = "nexora.users.export.enabled", matchIfMissing = true)
public class DataExportWorker {

    private static final Logger log = LoggerFactory.getLogger(DataExportWorker.class);

    /**
     * Exports produced per pass.
     *
     * <p>Two, and deliberately fewer than the deletion worker's five. An export is a large read of one account's
     * data plus a compressed write, and unlike a deletion it has a person waiting on it — so the useful thing to
     * optimise is not throughput but never letting a batch of exports monopolise the connection pool.
     */
    private static final int BATCH = 2;

    /** How long an {@code IN_PROGRESS} export may sit before it is assumed to belong to a dead pod. */
    private static final Duration STALLED_AFTER = Duration.ofMinutes(20);

    /** How many expired archives to delete per pass. Cheap operations; the bound is on the storage calls. */
    private static final int EXPIRY_BATCH = 50;

    private final DataRequestRepository requests;
    private final List<AccountExport> participants;
    private final TableExporter tableExporter;
    private final ObjectStoragePort storage;
    private final NexoraProperties properties;
    private final TransactionTemplate readOnlyTransaction;
    /** One committed unit per archive cleared. See the constructor for why this is not an annotation. */
    private final TransactionTemplate writeTransaction;
    private final MeterRegistry meterRegistry;
    /** Announces a finished export. See {@link #recordExport}. */
    private final DomainEventPublisher events;
    private final Clock clock;
    /** Parts 2..N of a multi-part export, and the size of each (V1047). Part 1 is also on the request row. */
    private final ExportPartStore parts;
    /** {@code nexora.users.export.max-part-bytes}: the size one part is planned to stay under. */
    private final long maxPartBytes;
    /** {@code nexora.users.export.max-file-bytes}: ceiling on the media originals one export may carry. */
    private final long maxFileBytes;

    /** Held, not derived. A gauge registered against a local number is weakly referenced and stops updating. */
    private final AtomicLong dueCount = new AtomicLong();
    private final AtomicLong stalledCount = new AtomicLong();
    private boolean gaugesRegistered;

    public DataExportWorker(DataRequestRepository requests,
                            List<AccountExport> participants,
                            TableExporter tableExporter,
                            ObjectStoragePort storage,
                            NexoraProperties properties,
                            PlatformTransactionManager transactionManager,
                            MeterRegistry meterRegistry,
                            DomainEventPublisher events,
                            Clock clock,
                            ExportPartStore parts,
                            @org.springframework.beans.factory.annotation.Value(
                                    "${nexora.users.export.max-part-bytes:1073741824}") long maxPartBytes,
                            @org.springframework.beans.factory.annotation.Value(
                                    "${nexora.users.export.max-file-bytes:53687091200}") long maxFileBytes) {
        if (maxPartBytes < 1_048_576) {
            throw new IllegalStateException("nexora.users.export.max-part-bytes must be at least 1 MiB");
        }
        this.parts = parts;
        this.maxPartBytes = maxPartBytes;
        this.maxFileBytes = maxFileBytes;
        this.requests = requests;
        this.events = events;
        this.participants = participants.stream()
                .sorted(Comparator.comparingInt(AccountExport::order)
                        .thenComparing(AccountExport::participantName))
                .toList();
        this.tableExporter = tableExporter;
        this.storage = storage;
        this.properties = properties;

        // An explicit template rather than @Transactional on a method of this class. A scheduled method calling
        // its own @Transactional method does not pass through the Spring proxy, so the annotation is silently
        // inert — and here "silently" means the fetch size is ignored and a large account is buffered whole. This
        // codebase has already been caught by exactly that in OutboxDrainWorker.
        this.readOnlyTransaction = new TransactionTemplate(transactionManager);
        this.readOnlyTransaction.setReadOnly(true);

        // The same fix, for the write side, which the paragraph above had missed.
        //
        // `clearExportKey` was annotated @Transactional(REQUIRES_NEW) and called from
        // `deleteExpiredArchives` on `this` — so it went through no proxy and got no transaction, exactly the
        // failure the comment above describes. The REQUIRES_NEW was the point of it: one archive whose delete
        // fails must not roll back the clears for the archives already deleted in the same pass. Inert, each
        // clear was its own auto-commit, which happens to give the same isolation by accident and would have
        // stopped doing so the moment anything wrapped the pass in a transaction.
        //
        // Found by TransactionBoundaryArchTest, which was written for the three workers where this had gone
        // wrong and immediately found a fourth.
        this.writeTransaction = new TransactionTemplate(transactionManager);
        this.writeTransaction.setPropagationBehavior(
                org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);

        this.meterRegistry = meterRegistry;
        this.clock = clock;

        log.info("Data export worker configured with {} participant(s): {}",
                this.participants.size(),
                this.participants.stream().map(AccountExport::participantName).toList());
    }

    // ------------------------------------------------------------------ schedules

    /** Produces archives for exports that have been requested and not yet started. */
    @Scheduled(fixedDelayString = "${nexora.workers.export-interval:PT1M}",
            initialDelayString = "${nexora.workers.export-initial-delay:PT30S}")
    public void runDueExports() {
        registerGauges();

        List<DataRequestEntity> due = requests.findDueExports(Limit.of(BATCH));
        dueCount.set(due.size());

        for (DataRequestEntity request : due) {
            process(request);
        }
    }

    /**
     * Restarts exports that began and did not finish.
     *
     * <p>Safe to restart from the beginning because producing an archive writes nothing to the account. The only
     * side effect of a repeat is a second object in storage under a new key — and the key is derived from the
     * request id, so it is the same key and the second write replaces the first.
     */
    @Scheduled(fixedDelayString = "${nexora.workers.export-resume-interval:PT10M}",
            initialDelayString = "${nexora.workers.export-initial-delay:PT30S}")
    public void resumeStalledExports() {
        registerGauges();

        Instant cutoff = clock.instant().minus(STALLED_AFTER);
        List<DataRequestEntity> stalled = requests.findStalledExports(cutoff, Limit.of(BATCH));
        stalledCount.set(stalled.size());

        if (!stalled.isEmpty()) {
            log.warn("Resuming {} stalled data export(s)", stalled.size());
        }
        for (DataRequestEntity request : stalled) {
            process(request);
        }
    }

    /**
     * Deletes archives whose seven days are up.
     *
     * <p>Storage first, then the row. If the delete succeeds and the process dies before the row is cleared, the
     * next pass finds the same row, deletes an object that is already gone (a no-op) and clears it. The other
     * order would leave an archive nobody can find.
     */
    @Scheduled(fixedDelayString = "${nexora.workers.export-expiry-interval:PT1H}",
            initialDelayString = "${nexora.workers.export-initial-delay:PT30S}")
    public void deleteExpiredArchives() {
        Instant now = clock.instant();
        List<DataRequestEntity> expired = requests.findExpiredExports(now, Limit.of(EXPIRY_BATCH));
        if (expired.isEmpty()) {
            return;
        }

        for (DataRequestEntity request : expired) {
            String key = request.getExportObjectKey();
            try {
                // Every part, then the row's own key (part 1, or the only key of an export that predates parts).
                for (ExportPartStore.StoredPart part : parts.list(request.getId())) {
                    storage.delete(exportsBucket(), part.objectKey());
                }
                storage.delete(exportsBucket(), key);
                writeTransaction.executeWithoutResult(status -> clearExportKey(request.getId()));
                meterRegistry.counter("nexora_export_archives_expired_total").increment();
                log.info("Deleted expired export archive for request {}", request.getId());
            } catch (RuntimeException e) {
                // Left for the next pass. Clearing the key on a failed delete would orphan the object: the row
                // would stop naming it and no retention job would ever look at it again.
                log.error("Could not delete expired export archive {} for request {}; will retry",
                        key, request.getId(), e);
            }
        }
    }

    // ------------------------------------------------------------------ producing one archive

    /**
     * Produces one archive end to end.
     *
     * <p>Not transactional. The read is, the status writes each are, and this method is the coordinator that has
     * to survive either failing.
     */
    void process(DataRequestEntity request) {
        UUID requestId = request.getId();
        UUID userId = request.getUserId();
        Instant startedAt = clock.instant();

        // A queue read is a hint, not a claim. Do not allocate scratch space, read account contents
        // or write an archive until the current ledger row is claimed in a committed transaction.
        if (!claimInProgress(requestId, startedAt)) {
            return;
        }
        log.info("Starting data export {} for account {}", requestId, userId);

        Path workDir;
        try {
            workDir = Files.createTempDirectory("nexora-export-" + requestId + "-");
        } catch (IOException e) {
            recordFailure(requestId, "Could not create a working directory for the export.");
            log.error("Export {} could not create a work directory", requestId, e);
            return;
        }

        try {
            // Checked before any dataset is written, so a schema rename fails the export loudly instead of
            // producing an archive that is quietly missing a column somebody is entitled to. Deliberately not a
            // startup failure: a drifted declaration is a gap in a data right, not a security hole, and taking
            // the API down for it would be a worse outcome than one visibly failed export.
            assertParticipantColumnsExist();

            // Each part is uploaded as soon as it is assembled and then deleted locally, so the disk an export needs is
            // one part's worth rather than the account's. Nothing is recorded until every part is up: a crash midway
            // leaves objects under this request's prefix and a row that names none of them, and the rerun overwrites
            // the same keys.
            List<ExportPartStore.StoredPart> stored = new java.util.ArrayList<>();
            ExportArchiveBuilder.Built built = build(requestId, userId, workDir, part -> {
                String partKey = objectKey(userId, requestId, part.number(), part.count());
                storage.putDerivedFile(exportsBucket(), partKey, part.archive(), "application/zip");
                stored.add(new ExportPartStore.StoredPart(part.number(), partKey, part.manifestSha256(),
                        part.sizeBytes()));
            });

            Instant completedAt = clock.instant();
            Instant expiresAt = completedAt.plus(DataRequestEntity.EXPORT_AVAILABILITY);
            // Through the template, not the annotation: this is a self-call from a scheduled path, so an annotation
            // would be inert — and the ready event below must commit with the status write or not at all.
            writeTransaction.executeWithoutResult(status ->
                    recordExport(requestId, userId, stored, expiresAt, completedAt));

            meterRegistry.counter("nexora_export_completed_total").increment();
            meterRegistry.summary("nexora_export_archive_bytes").record(built.sizeBytes());

            log.info("Export {} ready for account {}: {} part(s), {} dataset(s), {} row(s), {} file(s), {} byte(s), "
                            + "{} stated omission(s), expires {}",
                    requestId, userId, built.parts().size(), built.datasetCount(), built.totalRows(),
                    built.fileCount(), built.sizeBytes(), built.omissionCount(), expiresAt);

        } catch (ExportArchiveBuilder.ExportTooLargeException e) {
            // Terminal, and the reason says so in the person's terms. Retrying would fail identically, and a
            // truncated archive is the one outcome that must not happen — see ExportArchiveBuilder.
            meterRegistry.counter("nexora_export_failed_total", "reason", "too_large").increment();
            log.error("Export {} exceeded the archive ceiling", requestId, e);
            rejectExport(requestId,
                    "Your account holds more data than an export can carry, even split into parts. Contact "
                            + properties.branding().supportEmail() + " and we will produce it for you.");
        } catch (RuntimeException e) {
            // RuntimeException alone: UncheckedIOException is one, and naming both is a compile error. Kept as a
            // single arm rather than two so that every non-terminal failure is recorded identically.
            meterRegistry.counter("nexora_export_failed_total", "reason", "error").increment();
            log.error("Export {} failed for account {}; it stays IN_PROGRESS and will be retried",
                    requestId, userId, e);
            recordFailure(requestId,
                    "The export did not finish (" + e.getClass().getSimpleName() + "). We will retry it.");
        } finally {
            deleteRecursively(workDir);
        }
    }

    /**
     * Runs every participant into one archive.
     *
     * <p>The transaction wraps the participants and not the ZIP assembly, so a database connection is not held
     * while bytes are compressed.
     */
    private ExportArchiveBuilder.Built build(UUID requestId, UUID userId, Path workDir,
                                             ExportArchiveBuilder.PartConsumer uploader) {
        try (ExportArchiveBuilder builder = new ExportArchiveBuilder(
                workDir,
                requestId,
                userId,
                properties.branding().productName(),
                clock.instant(),
                maxArchiveBytes(),
                maxPartBytes,
                maxFileBytes)) {

            readOnlyTransaction.executeWithoutResult(status -> {
                for (AccountExport participant : participants) {
                    try {
                        participant.export(userId, builder);
                    } catch (ExportArchiveBuilder.ExportTooLargeException e) {
                        // Not wrapped: it is the one terminal failure, and process() recognises it by type. Wrapped, it
                        // arrived as a generic failure and the export was retried forever against the same ceiling.
                        throw e;
                    } catch (RuntimeException e) {
                        // Rethrown with the participant named. A stack trace from deep inside a shared
                        // TableExporter says nothing about which module's declaration is wrong.
                        throw new IllegalStateException(
                                "Export participant " + participant.participantName() + " failed", e);
                    }
                }
            });

            // Outside the transaction: this is where media originals are fetched, and no connection is held while
            // they move.
            return builder.build(uploader);
        }
    }

    private void assertParticipantColumnsExist() {
        for (AccountExport participant : participants) {
            participant.disclosedColumns().forEach((table, columns) -> {
                try {
                    tableExporter.assertColumnsExist(table, columns);
                } catch (IllegalStateException e) {
                    throw new IllegalStateException(
                            "Participant " + participant.participantName() + ": " + e.getMessage(), e);
                }
            });
        }
    }

    /**
     * {@code {userId}/{requestId}/export.zip}, as {@code PRIVACY_MODEL.md} §7 specifies.
     *
     * <p>The account id is the leading path segment so that {@code deletePrefix(exports, userId + "/")} reaches
     * every archive the account ever produced. An archive that survived the deletion of the account it describes
     * would be the worst leftover in the system — a complete copy of somebody we told we had erased.
     *
     * <p>Derived from the request id rather than generated, which is what makes a restarted export idempotent: the
     * second run overwrites the first object instead of orphaning it.
     */
    static String objectKey(UUID userId, UUID requestId) {
        return userId + "/" + requestId + "/export.zip";
    }

    /**
     * The key of one part. A single-part export keeps {@link #objectKey(UUID, UUID)} exactly, so nothing that knew the
     * old layout changes; parts of a multi-part export sit beside it under the same prefix.
     */
    static String objectKey(UUID userId, UUID requestId, int part, int partCount) {
        return partCount == 1
                ? objectKey(userId, requestId)
                : userId + "/" + requestId + "/export-part-%03d.zip".formatted(part);
    }

    private String exportsBucket() {
        String bucket = properties.storage().exportsBucket();
        if (bucket == null || bucket.isBlank()) {
            // Not defaulted to the media bucket. The media bucket is CDN-backed and world-readable by design,
            // and putting a complete copy of an account in it would be a disclosure, not a misconfiguration.
            throw new IllegalStateException(
                    "nexora.storage.exports-bucket is not configured, and an export archive must never be "
                            + "written to the CDN-backed media bucket");
        }
        return bucket;
    }

    private long maxArchiveBytes() {
        return properties.limits().maxExportArchiveBytes();
    }

    // ------------------------------------------------------------------ status writes
    //
    // REQUIRES_NEW, each of them, so a status write survives whatever the read transaction did. An export that
    // failed and could not record that it failed is one nobody will find.

    boolean claimInProgress(UUID requestId, Instant now) {
        return Boolean.TRUE.equals(writeTransaction.execute(status ->
                requests.findByIdForUpdate(requestId).map(request -> {
                    // Same row lock as staff cancellation. Another worker may have claimed it,
                    // or staff cancelled it after our due/stalled query returned.
                    if (request.getRequestType() != DataRequestEntity.RequestType.EXPORT) {
                        return false;
                    }
                    boolean due = request.getStatus() == DataRequestEntity.Status.VERIFIED;
                    boolean stalled = request.getStatus() == DataRequestEntity.Status.IN_PROGRESS
                            && request.getStartedAt() != null
                            && request.getStartedAt().isBefore(now.minus(STALLED_AFTER));
                    if (!due && !stalled) {
                        return false;
                    }
                    request.markInProgress(now);
                    requests.save(request);
                    return true;
                }).orElse(false)));
    }

    /**
     * Records the archive and announces it.
     *
     * <p>Called inside {@link #writeTransaction}. The {@link DataExportEvents.ExportReady} event is appended to the
     * outbox in the same transaction as the status change, so the person is told exactly when — and only if — the
     * row says the export is ready. {@code DataExportReadyMailer} sends the email and {@code notifications} writes the
     * in-app notification; neither carries a download link, only the settings page.
     */
    void recordExport(UUID requestId, UUID userId, List<ExportPartStore.StoredPart> stored, Instant expiresAt,
                      Instant now) {
        requests.findById(requestId).ifPresent(request -> {
            // Part 1 on the row, as the single-part contract has always read it; every part in the part table.
            ExportPartStore.StoredPart first = stored.get(0);
            request.recordExport(first.objectKey(), first.manifestHash(), expiresAt);
            parts.replace(requestId, stored);
            // COMPLETED and not PARTIALLY_FULFILLED. An export states its omissions inside the archive, where
            // the person reads them; reusing the deletion path's "partial" status would put a word on the row
            // that means something different here and would show up as a failure in the client.
            request.markCompleted(now, false);
            requests.save(request);
            events.publish(DataExportEvents.ExportReady.of(userId, requestId, expiresAt, now));
        });
    }

    /** Records why an attempt failed without making the request terminal. It will be retried. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    void recordFailure(UUID requestId, String reason) {
        requests.findById(requestId).ifPresent(request -> {
            request.recordAttemptFailure(reason);
            requests.save(request);
        });
    }

    /** Refuses the request outright. Only for failures that a retry cannot fix. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    void rejectExport(UUID requestId, String reason) {
        requests.findById(requestId).ifPresent(request -> {
            request.markFailed(reason);
            requests.save(request);
        });
    }

    /**
     * Clears the stored object key once the archive is gone.
     *
     * <p>Deliberately not annotated: the caller wraps it in {@link #writeTransaction}, because an annotation on a
     * method called from within this bean is inert. It carried {@code @Transactional(REQUIRES_NEW)} until
     * {@code TransactionBoundaryArchTest} pointed out that nothing was reading it.
     */
    void clearExportKey(UUID requestId) {
        parts.deleteFor(requestId);
        requests.findById(requestId).ifPresent(request -> {
            request.clearExport();
            requests.save(request);
        });
    }

    // ------------------------------------------------------------------ plumbing

    private void deleteRecursively(Path directory) {
        if (directory == null || !Files.exists(directory)) {
            return;
        }
        try (Stream<Path> walk = Files.walk(directory)) {
            walk.sorted(Comparator.reverseOrder()).forEach(path -> {
                try {
                    Files.deleteIfExists(path);
                } catch (IOException e) {
                    log.warn("Could not delete export temporary file {}", path, e);
                }
            });
        } catch (IOException e) {
            // Logged and not thrown. A leftover temporary directory is an operational annoyance; masking the
            // real failure of the export with a cleanup error would be worse.
            log.warn("Could not clean the export work directory {}", directory, e);
        }
    }

    private synchronized void registerGauges() {
        if (gaugesRegistered) {
            return;
        }
        meterRegistry.gauge("nexora_export_due", dueCount);
        meterRegistry.gauge("nexora_export_stalled", stalledCount);
        gaugesRegistered = true;
    }

    /** Exposed for the coverage reporter, which lists what each participant discloses. */
    List<AccountExport> participants() {
        return participants;
    }

    Map<String, List<String>> disclosedColumnsOf(AccountExport participant) {
        return participant.disclosedColumns();
    }
}
