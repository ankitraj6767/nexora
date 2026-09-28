package com.nexora.security.domain;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.storage.ArchiveStorageProperties;
import com.nexora.platform.storage.WriteOnceObjectStore;
import com.nexora.security.infrastructure.AuditSealStore;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Ships {@code security_audit_event} to the off-account archive, one sealed batch per shard at a time.
 *
 * <h2>What a seal is</h2>
 * The rows of one shard after its last sealed row, in sequence order, checked to continue the hash chain from the
 * last sealed row hash, written as a <b>batch</b> object; then a <b>manifest</b> naming the range, the batch's
 * SHA-256, the last row hash and the previous seal's hash ({@link AuditSealManifest}); then a ledger row in
 * {@code security_audit_seal}. Both objects are write-once ({@link WriteOnceObjectStore#putIfAbsent}) into a bucket
 * with Object Lock in compliance mode in a separate AWS account, so once a seal exists nobody — not an operator with
 * the database, not the application, not the production account's root — can remove the record that the chain
 * reached that row with that hash.
 *
 * <p>That is what closes the gap {@code TODO.md} recorded: rows removed from the end of a shard now leave the
 * database tip behind the last sealed row, and {@code POST /admin/audit/verify} reports it.
 *
 * <h2>It refuses to seal a broken chain</h2>
 * Sealing rows whose first {@code prev_hash} does not match the last sealed row hash would be notarising the
 * tampering. The shard is skipped, the error is logged and counted, and the verifier names the break.
 *
 * <h2>Crash and concurrency</h2>
 * One shard per transaction, under a per-shard advisory lock, so two {@code workers} instances never race for the
 * same seal index. The archive write happens before the ledger insert; a crash between them leaves an archived
 * manifest the ledger does not know. The next run finds its create refused and, if it may read the archive, adopts
 * the archived manifest when it chains from the ledger tip and names a row whose hash still matches — the
 * crash-recovery case. Anything else at that key means the ledger was rolled back (or something else wrote there),
 * which is reported as a conflict and never overwritten.
 *
 * <p>Off unless {@code nexora.audit.archive.enabled=true}; {@code nexora.audit.archive.sealer-enabled} (default true)
 * keeps it to one deployable — the workers process — while the api still verifies against the archive.
 */
@Component
@ConditionalOnProperty(name = {"nexora.audit.archive.enabled", "nexora.audit.archive.sealer-enabled"},
        havingValue = "true")
public class AuditArchiveSealer {

    private static final Logger log = LoggerFactory.getLogger(AuditArchiveSealer.class);

    /** Matches {@code AuditWriter}'s shard count. */
    static final int SHARDS = 16;

    /** At most this many batches per shard per run, so a first enable over a large history is spread out. */
    static final int MAX_BATCHES_PER_RUN = 20;

    /** Bound on reading back an archived manifest. Manifests are a few hundred bytes. */
    private static final long MAX_MANIFEST_BYTES = 64 * 1024;

    private final AuditSealStore ledger;
    private final WriteOnceObjectStore archive;
    private final ArchiveStorageProperties properties;
    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;
    private final TransactionTemplate shardTransaction;

    /** Epoch seconds of the last pass that completed without an error on any shard; zero until one has. */
    private final AtomicLong lastCleanPassEpochSecond = new AtomicLong(0);

    public AuditArchiveSealer(AuditSealStore ledger,
                              WriteOnceObjectStore archive,
                              ArchiveStorageProperties properties,
                              ObjectMapper objectMapper,
                              Clock clock,
                              ObjectProvider<MeterRegistry> meters,
                              PlatformTransactionManager transactions) {
        this.ledger = ledger;
        this.archive = archive;
        this.properties = properties;
        this.objectMapper = objectMapper;
        this.clock = clock;
        this.meters = meters;
        this.shardTransaction = new TransactionTemplate(transactions);
        this.shardTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /** One pass over every shard. Hourly by default ({@code nexora.audit.archive.interval}). */
    @Scheduled(fixedDelayString = "${nexora.audit.archive.interval:PT1H}",
            initialDelayString = "${nexora.audit.archive.initial-delay:PT10M}")
    public void sealAll() {
        int sealed = 0;
        boolean clean = true;
        for (int shard = 0; shard < SHARDS; shard++) {
            try {
                for (int batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
                    Outcome outcome = sealNext(shard);
                    if (outcome == Outcome.SEALED || outcome == Outcome.ADOPTED) {
                        sealed++;
                        continue;
                    }
                    break;
                }
            } catch (RuntimeException e) {
                clean = false;
                count("error");
                log.error("Audit archive: shard {} could not be sealed this pass. Until it is, rows written to it "
                          + "since its last seal are not protected against end-truncation (RB-23).", shard, e);
            }
        }
        if (clean) {
            lastCleanPassEpochSecond.set(clock.instant().getEpochSecond());
        }
        log.info("Audit archive pass: {} seal(s) written to {}{}", sealed, archive.location(),
                clean ? "" : " — with errors, see above");
    }

    /**
     * Seals the next batch of one shard, in its own transaction.
     *
     * <p>Package-private so the test can drive a shard directly.
     */
    Outcome sealNext(int shard) {
        Outcome outcome = shardTransaction.execute(status -> {
            if (!ledger.tryLockShard(shard)) {
                return Outcome.LOCKED;
            }
            return sealUnderLock(shard);
        });
        if (outcome != null && outcome != Outcome.NOTHING_TO_SEAL && outcome != Outcome.LOCKED) {
            count(outcome.name().toLowerCase(java.util.Locale.ROOT));
        }
        return outcome;
    }

    private Outcome sealUnderLock(int shard) {
        Optional<AuditSealStore.SealRecord> tip = ledger.latest(shard);
        long afterSeq = tip.map(AuditSealStore.SealRecord::toSeq).orElse(0L);
        List<AuditSealStore.SealableRow> rows = ledger.rowsAfter(shard, afterSeq, properties.batchMaxRows());
        if (rows.isEmpty()) {
            return Outcome.NOTHING_TO_SEAL;
        }

        byte[] expectedPrev = tip.map(AuditSealStore.SealRecord::lastRowHash).orElse(AuditSealManifest.GENESIS);
        refuseUnlessContiguous(shard, afterSeq, expectedPrev, rows);

        AuditSealStore.SealableRow first = rows.get(0);
        AuditSealStore.SealableRow last = rows.get(rows.size() - 1);
        long sealIndex = tip.map(t -> t.sealIndex() + 1).orElse(1L);
        byte[] prevSealHash = tip.map(AuditSealStore.SealRecord::sealHash).orElse(AuditSealManifest.GENESIS);

        byte[] batchBytes = batchBytes(shard, sealIndex, rows);
        AuditSealManifest manifest = new AuditSealManifest(shard, sealIndex, first.sequenceNo(), last.sequenceNo(),
                first.id(), last.id(), rows.size(), last.rowHash(), prevSealHash,
                AuditSealManifest.sha256(batchBytes), clock.instant());

        String prefix = properties.prefix();
        String batchKey = AuditSealManifest.batchKey(prefix, shard, sealIndex, manifest.fromSeq(), manifest.toSeq());
        String manifestKey = AuditSealManifest.manifestKey(prefix, shard, sealIndex);

        // Batch before manifest: a manifest must never name a batch that is not there. A refused batch create is
        // fine — the key carries the range, so an existing object there is this exact batch from an earlier attempt.
        archive.putIfAbsent(batchKey, batchBytes, "application/json");

        WriteOnceObjectStore.PutOutcome put =
                archive.putIfAbsent(manifestKey, manifest.objectBytes(), "application/json");
        if (put == WriteOnceObjectStore.PutOutcome.CREATED) {
            ledger.insert(record(manifest, manifestKey, batchKey));
            return Outcome.SEALED;
        }
        return reconcileExisting(shard, sealIndex, afterSeq, prevSealHash, manifestKey);
    }

    /**
     * The manifest key was already taken. Either an earlier attempt archived it and crashed before the ledger
     * insert, or the ledger no longer knows about a seal the archive holds.
     */
    private Outcome reconcileExisting(int shard, long sealIndex, long afterSeq, byte[] prevSealHash,
                                      String manifestKey) {
        Optional<byte[]> existing;
        try {
            existing = archive.read(manifestKey, MAX_MANIFEST_BYTES);
        } catch (WriteOnceObjectStore.ReadNotPermitted e) {
            throw new SealConflict(("Shard %d: the archive already holds seal %d, which the ledger does not "
                    + "record, and this principal cannot read it to tell a crashed attempt from a rolled-back "
                    + "ledger. Compare %s with the ledger by hand (RB-23).").formatted(shard, sealIndex, manifestKey));
        }
        if (existing.isEmpty()) {
            throw new SealConflict("Shard %d: the archive refused seal %d as existing but it cannot be read back"
                    .formatted(shard, sealIndex));
        }

        AuditSealManifest.Parsed parsed;
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> json = objectMapper.readValue(existing.get(), Map.class);
            parsed = AuditSealManifest.parse(json);
        } catch (java.io.IOException | RuntimeException e) {
            throw new SealConflict("Shard %d: the archived seal %d at %s is not a readable manifest"
                    .formatted(shard, sealIndex, manifestKey));
        }

        AuditSealManifest archived = parsed.manifest();
        boolean selfConsistent = Arrays.equals(archived.sealHash(), parsed.claimedSealHash());
        boolean chainsFromTip = archived.shard() == shard
                && archived.sealIndex() == sealIndex
                && archived.fromSeq() == afterSeq + 1
                && Arrays.equals(archived.prevSealHash(), prevSealHash);
        boolean rowStillMatches = ledger.rowHashAt(shard, archived.toSeq())
                .map(hash -> Arrays.equals(hash, archived.lastRowHash()))
                .orElse(false);

        if (selfConsistent && chainsFromTip && rowStillMatches) {
            log.warn("Audit archive: shard {} seal {} was archived by an earlier attempt that did not record it; "
                     + "adopting the archived manifest into the ledger", shard, sealIndex);
            String batchKey = AuditSealManifest.batchKey(properties.prefix(), shard, sealIndex,
                    archived.fromSeq(), archived.toSeq());
            ledger.insert(record(archived, manifestKey, batchKey));
            return Outcome.ADOPTED;
        }

        throw new SealConflict(("AUDIT ARCHIVE CONFLICT. Shard %d: the archive holds seal %d (seq %d..%d) that "
                + "does not continue from the ledger tip (selfConsistent=%s, chainsFromTip=%s, rowStillMatches=%s). "
                + "The seal ledger or the audit table has been rolled back or rewritten since it was sealed. "
                + "Treat as a suspected compromise of the audit trail (RB-07).")
                .formatted(shard, sealIndex, archived.fromSeq(), archived.toSeq(),
                        selfConsistent, chainsFromTip, rowStillMatches));
    }

    private static void refuseUnlessContiguous(int shard, long afterSeq, byte[] expectedPrev,
                                               List<AuditSealStore.SealableRow> rows) {
        long expectedSeq = afterSeq + 1;
        byte[] previous = expectedPrev;
        for (AuditSealStore.SealableRow row : rows) {
            if (row.sequenceNo() != expectedSeq) {
                throw new SealRefused("Shard %d: expected sequence %d after the last seal, found %d"
                        .formatted(shard, expectedSeq, row.sequenceNo()));
            }
            if (!Arrays.equals(row.prevHash(), previous)) {
                throw new SealRefused(("Shard %d: row %d does not chain from %s; refusing to seal a broken chain. "
                        + "Run POST /admin/audit/verify (RB-07).").formatted(shard, row.sequenceNo(),
                        expectedSeq == afterSeq + 1 ? "the last sealed row hash" : "its predecessor"));
            }
            previous = row.rowHash();
            expectedSeq++;
        }
    }

    private byte[] batchBytes(int shard, long sealIndex, List<AuditSealStore.SealableRow> rows) {
        Map<String, Object> batch = new LinkedHashMap<>();
        batch.put("format", "nexora.audit-batch/v1");
        batch.put("shard", shard);
        batch.put("sealIndex", sealIndex);
        batch.put("fromSeq", rows.get(0).sequenceNo());
        batch.put("toSeq", rows.get(rows.size() - 1).sequenceNo());
        batch.put("rows", rows.stream().map(AuditSealStore.SealableRow::document).toList());
        try {
            return objectMapper.writeValueAsBytes(batch);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Could not serialise audit batch for shard " + shard, e);
        }
    }

    private AuditSealStore.SealRecord record(AuditSealManifest manifest, String manifestKey, String batchKey) {
        return new AuditSealStore.SealRecord(manifest.shard(), manifest.sealIndex(), manifest.fromSeq(),
                manifest.toSeq(), manifest.firstEventId(), manifest.lastEventId(), manifest.count(),
                manifest.lastRowHash(), manifest.prevSealHash(), manifest.sealHash(), manifest.batchSha256(),
                archive.location(), manifestKey, batchKey, manifest.sealedAt());
    }

    /**
     * The alertable signal: seconds since a pass completed on every shard without error. Climbs when the sealer
     * stops running or keeps failing, which is the "audit archive batch sealed in the last 2 h" check in
     * {@code DISASTER_RECOVERY.md} §6.
     */
    @jakarta.annotation.PostConstruct
    void registerGauges() {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry == null) {
            return;
        }
        registry.gauge("nexora.security.audit_archive.last_clean_pass_age_seconds", this, sealer -> {
            long last = sealer.lastCleanPassEpochSecond.get();
            return last == 0 ? Duration.ofDays(3650).toSeconds()
                    : Math.max(0, sealer.clock.instant().getEpochSecond() - last);
        });
    }

    private void count(String outcome) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter("nexora.security.audit_archive.seals", "outcome", outcome).increment();
        }
    }

    enum Outcome {
        SEALED,
        ADOPTED,
        NOTHING_TO_SEAL,
        LOCKED
    }

    /** The rows after the last seal do not continue its chain. */
    static final class SealRefused extends RuntimeException {
        SealRefused(String message) {
            super(message);
        }
    }

    /** The archive holds a seal the ledger does not, and it is not a recoverable crash. */
    static final class SealConflict extends RuntimeException {
        SealConflict(String message) {
            super(message);
        }
    }
}
