package com.nexora.security.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.admin.api.AdminAuditTrail.ChainBreak;
import com.nexora.admin.api.AdminAuditTrail.SealCheck;
import com.nexora.platform.storage.ArchiveStorageProperties;
import com.nexora.platform.storage.WriteOnceObjectStore;
import com.nexora.security.infrastructure.AuditSealStore;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalLong;

/**
 * Compares each audit shard's database tip with its latest seal — the half of chain verification that needs an
 * anchor outside the chain.
 *
 * <h2>What each status means</h2>
 * <ul>
 *   <li>{@code TRUNCATED} — the database's newest sequence number is behind the last sealed one, or the sealed row
 *       itself is gone. Rows were removed from the end of the shard: the case the hash chain alone cannot see.</li>
 *   <li>{@code REWRITTEN} — the row at the sealed position exists but its hash is not the sealed hash: the shard was
 *       rolled back and re-chained from before the seal.</li>
 *   <li>{@code LEDGER_BROKEN} — the seals themselves do not chain (index gap, range gap, {@code prevSealHash}
 *       mismatch, or a seal hash that does not recompute).</li>
 *   <li>{@code ARCHIVE_MISMATCH} — with archive reads enabled: the latest ledger seal is not what the archive holds,
 *       or the archive holds a <em>later</em> seal than the ledger does. The second is how a rolled-back ledger is
 *       caught: the archive is write-once and in another account, so the seal cannot be removed there.</li>
 *   <li>{@code UNSEALED} — the shard has rows and no seal yet. Not a break; the head is simply not protected.</li>
 * </ul>
 *
 * <p>Without archive reads, the comparison trusts the ledger table, which lives in the same database. That still
 * catches truncation by anyone who removed audit rows without also finding and removing the ledger rows — and
 * removing those is refused by grants and a trigger — but it is not independent, and
 * {@link Result#archiveCrossChecked()} says so.
 */
@Component
public class AuditSealVerifier {

    private static final long MAX_MANIFEST_BYTES = 64 * 1024;

    private final AuditSealStore ledger;
    private final ObjectProvider<WriteOnceObjectStore> archive;
    private final ArchiveStorageProperties properties;
    private final ObjectMapper objectMapper;

    public AuditSealVerifier(AuditSealStore ledger,
                             ObjectProvider<WriteOnceObjectStore> archive,
                             ArchiveStorageProperties properties,
                             ObjectMapper objectMapper) {
        this.ledger = ledger;
        this.archive = archive;
        this.properties = properties;
        this.objectMapper = objectMapper;
    }

    public Result check(int shards) {
        WriteOnceObjectStore store = properties.enabled() ? archive.getIfAvailable() : null;
        boolean archiveEnabled = store != null;
        boolean readArchive = archiveEnabled && properties.verifyAgainstArchive();

        List<SealCheck> checks = new ArrayList<>();
        List<ChainBreak> breaks = new ArrayList<>();
        boolean everyShardAnchored = true;
        boolean everyShardCrossChecked = true;

        for (int s = 0; s < shards; s++) {
            final int shard = s;
            List<AuditSealStore.SealRecord> seals = ledger.all(shard);
            OptionalLong tip = ledger.maxSequence(shard);
            long tipSeq = tip.orElse(0);
            if (seals.isEmpty() && tip.isEmpty()) {
                continue;
            }
            if (seals.isEmpty()) {
                everyShardAnchored = false;
                everyShardCrossChecked = false;
                if (archiveEnabled) {
                    checks.add(new SealCheck(shard, "UNSEALED", 0, 0, 0, tipSeq, tipSeq, false,
                            "no seal yet; the whole shard is unprotected against end-truncation"));
                }
                continue;
            }

            AuditSealStore.SealRecord latest = seals.get(seals.size() - 1);
            Finding finding = ledgerFinding(seals)
                    .or(() -> tipFinding(shard, latest, tip))
                    .orElse(null);

            boolean archiveChecked = false;
            if (finding == null && readArchive) {
                try {
                    finding = archiveFinding(store, shard, latest).orElse(null);
                    archiveChecked = true;
                } catch (WriteOnceObjectStore.ReadNotPermitted e) {
                    archiveChecked = false;
                }
            }
            if (!archiveChecked) {
                everyShardCrossChecked = false;
            }

            long unsealed = Math.max(0, tipSeq - latest.toSeq());
            if (finding == null) {
                checks.add(new SealCheck(shard, "OK", seals.size(), latest.sealIndex(), latest.toSeq(), tipSeq,
                        unsealed, archiveChecked, archiveChecked
                                ? "tip continues from the last seal, which matches the archive"
                                : "tip continues from the last seal (ledger only; archive not read)"));
            } else {
                everyShardAnchored = false;
                checks.add(new SealCheck(shard, finding.status(), seals.size(), latest.sealIndex(),
                        latest.toSeq(), tipSeq, unsealed, archiveChecked, finding.detail()));
                breaks.add(new ChainBreak(shard, finding.sequenceNo(), null, null,
                        finding.status().toLowerCase(java.util.Locale.ROOT) + ": " + finding.detail()));
            }
        }

        boolean anyShard = !checks.isEmpty();
        return new Result(List.copyOf(checks), List.copyOf(breaks), archiveEnabled,
                readArchive && anyShard && everyShardCrossChecked,
                archiveEnabled && anyShard && everyShardAnchored);
    }

    /** The seals of one shard must chain among themselves. */
    private static Optional<Finding> ledgerFinding(List<AuditSealStore.SealRecord> seals) {
        byte[] previousHash = AuditSealManifest.GENESIS;
        long previousTo = 0;
        for (int i = 0; i < seals.size(); i++) {
            AuditSealStore.SealRecord seal = seals.get(i);
            if (seal.sealIndex() != i + 1) {
                return Optional.of(new Finding("LEDGER_BROKEN", seal.toSeq(),
                        "seal index %d where %d was expected".formatted(seal.sealIndex(), i + 1)));
            }
            if (seal.fromSeq() != previousTo + 1) {
                return Optional.of(new Finding("LEDGER_BROKEN", seal.fromSeq(),
                        "seal %d starts at seq %d, not %d".formatted(seal.sealIndex(), seal.fromSeq(),
                                previousTo + 1)));
            }
            if (!Arrays.equals(seal.prevSealHash(), previousHash)) {
                return Optional.of(new Finding("LEDGER_BROKEN", seal.fromSeq(),
                        "seal %d does not chain from seal %d".formatted(seal.sealIndex(), seal.sealIndex() - 1)));
            }
            if (!Arrays.equals(AuditSealManifest.of(seal).sealHash(), seal.sealHash())) {
                return Optional.of(new Finding("LEDGER_BROKEN", seal.toSeq(),
                        "seal %d's hash does not recompute from its own fields".formatted(seal.sealIndex())));
            }
            previousHash = seal.sealHash();
            previousTo = seal.toSeq();
        }
        return Optional.empty();
    }

    /** The database tip must reach the last sealed row, and that row must still carry the sealed hash. */
    private Optional<Finding> tipFinding(int shard, AuditSealStore.SealRecord latest, OptionalLong tip) {
        if (tip.isEmpty() || tip.getAsLong() < latest.toSeq()) {
            return Optional.of(new Finding("TRUNCATED", latest.toSeq(),
                    "database tip is seq %s but seal %d anchors seq %d: rows were removed from the end of the shard"
                            .formatted(tip.isEmpty() ? "none" : tip.getAsLong(), latest.sealIndex(),
                                    latest.toSeq())));
        }
        Optional<byte[]> sealedRow = ledger.rowHashAt(shard, latest.toSeq());
        if (sealedRow.isEmpty()) {
            return Optional.of(new Finding("TRUNCATED", latest.toSeq(),
                    "the sealed row at seq %d is gone".formatted(latest.toSeq())));
        }
        if (!Arrays.equals(sealedRow.get(), latest.lastRowHash())) {
            return Optional.of(new Finding("REWRITTEN", latest.toSeq(),
                    "the row at seq %d no longer has the hash seal %d recorded: the shard was rolled back and "
                            .formatted(latest.toSeq(), latest.sealIndex()) + "re-chained"));
        }
        return Optional.empty();
    }

    /**
     * The archive must hold exactly the ledger's latest seal, and nothing after it.
     *
     * @throws WriteOnceObjectStore.ReadNotPermitted when the principal is write-only
     */
    private Optional<Finding> archiveFinding(WriteOnceObjectStore store, int shard,
                                             AuditSealStore.SealRecord latest) {
        String prefix = properties.prefix();
        Optional<byte[]> archived = store.read(latest.manifestKey(), MAX_MANIFEST_BYTES);
        if (archived.isEmpty()) {
            return Optional.of(new Finding("ARCHIVE_MISMATCH", latest.toSeq(),
                    "the archive has no object for seal %d at %s".formatted(latest.sealIndex(), latest.manifestKey())));
        }
        AuditSealManifest.Parsed parsed;
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> json = objectMapper.readValue(archived.get(), Map.class);
            parsed = AuditSealManifest.parse(json);
        } catch (java.io.IOException | RuntimeException e) {
            return Optional.of(new Finding("ARCHIVE_MISMATCH", latest.toSeq(),
                    "the archived seal %d is not a readable manifest".formatted(latest.sealIndex())));
        }
        if (!parsed.manifest().sameSealAs(AuditSealManifest.of(latest))
                || !Arrays.equals(parsed.claimedSealHash(), latest.sealHash())) {
            return Optional.of(new Finding("ARCHIVE_MISMATCH", latest.toSeq(),
                    "the archived seal %d differs from the ledger's".formatted(latest.sealIndex())));
        }
        String nextKey = AuditSealManifest.manifestKey(prefix, shard, latest.sealIndex() + 1);
        if (store.read(nextKey, MAX_MANIFEST_BYTES).isPresent()) {
            return Optional.of(new Finding("ARCHIVE_MISMATCH", latest.toSeq(),
                    "the archive holds seal %d, which the ledger does not: the seal ledger was rolled back"
                            .formatted(latest.sealIndex() + 1)));
        }
        return Optional.empty();
    }

    private record Finding(String status, long sequenceNo, String detail) {
    }

    /**
     * @param archiveCrossChecked every shard's latest seal was compared with the archive
     * @param headAnchored        archive on, every shard with rows sealed, and every seal check passed
     */
    public record Result(List<SealCheck> checks, List<ChainBreak> breaks, boolean archiveEnabled,
                         boolean archiveCrossChecked, boolean headAnchored) {
    }
}
