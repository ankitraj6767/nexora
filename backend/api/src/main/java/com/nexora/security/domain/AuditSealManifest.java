package com.nexora.security.domain;

import com.nexora.security.infrastructure.AuditSealStore;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HexFormat;
import java.util.Map;
import java.util.UUID;

/**
 * The manifest of one sealed batch, and the seal hash over it.
 *
 * <h2>Canonical by construction</h2>
 * The seal hash is SHA-256 over {@link #canonicalJson()}, which is written field by field in a fixed order with
 * no whitespace and only values whose rendering is unambiguous (integers, lowercase hex, UUIDs, an ISO-8601
 * instant at microsecond precision). That makes it recomputable from a ledger row, from the archived object, or by
 * an auditor with {@code jq} and {@code sha256sum}, without trusting any JSON library's key order. The same lesson
 * {@code AuditWriter} records for the row hash: hash what can be reproduced, not what a serialiser happened to emit.
 *
 * <p>Microseconds because that is {@code timestamptz}'s precision: an instant with nanoseconds would hash
 * differently from the value the ledger reads back.
 *
 * <h2>Chained</h2>
 * {@code prevSealHash} is the previous seal's hash (32 zero bytes for a shard's first seal), so removing or
 * replacing a seal breaks every later one, and {@code lastRowHash} anchors the seal to the audit chain itself.
 */
public record AuditSealManifest(
        int shard,
        long sealIndex,
        long fromSeq,
        long toSeq,
        UUID firstEventId,
        UUID lastEventId,
        int count,
        byte[] lastRowHash,
        byte[] prevSealHash,
        byte[] batchSha256,
        Instant sealedAt
) {

    public static final String FORMAT = "nexora.audit-seal/v1";

    /** The {@code prevSealHash} of a shard's first seal. */
    public static final byte[] GENESIS = new byte[32];

    private static final HexFormat HEX = HexFormat.of();

    public AuditSealManifest {
        sealedAt = sealedAt.truncatedTo(ChronoUnit.MICROS);
    }

    /** The exact bytes the seal hash covers. */
    public String canonicalJson() {
        return "{\"format\":\"" + FORMAT + "\""
                + ",\"shard\":" + shard
                + ",\"sealIndex\":" + sealIndex
                + ",\"fromSeq\":" + fromSeq
                + ",\"toSeq\":" + toSeq
                + ",\"firstEventId\":\"" + firstEventId + "\""
                + ",\"lastEventId\":\"" + lastEventId + "\""
                + ",\"count\":" + count
                + ",\"lastRowHash\":\"" + HEX.formatHex(lastRowHash) + "\""
                + ",\"prevSealHash\":\"" + HEX.formatHex(prevSealHash) + "\""
                + ",\"batchSha256\":\"" + HEX.formatHex(batchSha256) + "\""
                + ",\"sealedAt\":\"" + sealedAt + "\""
                + "}";
    }

    public byte[] sealHash() {
        return sha256(canonicalJson().getBytes(StandardCharsets.UTF_8));
    }

    /** The archived object: the canonical manifest with its own hash appended as the last field. */
    public byte[] objectBytes() {
        String canonical = canonicalJson();
        return (canonical.substring(0, canonical.length() - 1)
                + ",\"sealHash\":\"" + HEX.formatHex(sealHash()) + "\"}").getBytes(StandardCharsets.UTF_8);
    }

    /** Rebuilds the manifest a ledger row describes, so its seal hash can be recomputed. */
    public static AuditSealManifest of(AuditSealStore.SealRecord seal) {
        return new AuditSealManifest(seal.shard(), seal.sealIndex(), seal.fromSeq(), seal.toSeq(),
                seal.firstEventId(), seal.lastEventId(), seal.rowCount(), seal.lastRowHash(),
                seal.prevSealHash(), seal.batchSha256(), seal.sealedAt());
    }

    /**
     * Parses an archived manifest object (as read back from the archive).
     *
     * @return the manifest, and the {@code sealHash} the object claims
     */
    public static Parsed parse(Map<String, Object> json) {
        if (!FORMAT.equals(json.get("format"))) {
            throw new IllegalArgumentException("Not a " + FORMAT + " manifest: " + json.get("format"));
        }
        AuditSealManifest manifest = new AuditSealManifest(
                ((Number) json.get("shard")).intValue(),
                ((Number) json.get("sealIndex")).longValue(),
                ((Number) json.get("fromSeq")).longValue(),
                ((Number) json.get("toSeq")).longValue(),
                UUID.fromString((String) json.get("firstEventId")),
                UUID.fromString((String) json.get("lastEventId")),
                ((Number) json.get("count")).intValue(),
                HEX.parseHex((String) json.get("lastRowHash")),
                HEX.parseHex((String) json.get("prevSealHash")),
                HEX.parseHex((String) json.get("batchSha256")),
                Instant.parse((String) json.get("sealedAt")));
        return new Parsed(manifest, HEX.parseHex((String) json.get("sealHash")));
    }

    /** Whether two manifests describe the same seal, field for field. */
    public boolean sameSealAs(AuditSealManifest other) {
        return canonicalJson().equals(other.canonicalJson());
    }

    public static byte[] sha256(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is required by every JVM", e);
        }
    }

    /** Archive keys. Zero-padded so a listing sorts in seal order. */
    public static String manifestKey(String prefix, int shard, long sealIndex) {
        return "%s/shard-%02d/%012d.manifest.json".formatted(prefix, shard, sealIndex);
    }

    /**
     * The batch key carries its range, so a retry after a crash that covers a different range cannot collide with
     * (and be mistaken for) the batch an earlier attempt wrote.
     */
    public static String batchKey(String prefix, int shard, long sealIndex, long fromSeq, long toSeq) {
        return "%s/shard-%02d/%012d.%012d-%012d.batch.json".formatted(prefix, shard, sealIndex, fromSeq, toSeq);
    }

    public record Parsed(AuditSealManifest manifest, byte[] claimedSealHash) {
    }

    // Arrays in a record: equality by content, and no hash bytes in toString.
    @Override
    public boolean equals(Object other) {
        return other instanceof AuditSealManifest that && canonicalJson().equals(that.canonicalJson());
    }

    @Override
    public int hashCode() {
        return canonicalJson().hashCode();
    }

    @Override
    public String toString() {
        return "AuditSealManifest[shard=%d, sealIndex=%d, seq=%d..%d]".formatted(shard, sealIndex, fromSeq, toSeq);
    }
}
