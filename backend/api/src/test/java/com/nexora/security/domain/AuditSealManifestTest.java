package com.nexora.security.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.id.Uuid7;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("audit seal manifest: canonical, chained, recomputable")
class AuditSealManifestTest {

    private static AuditSealManifest manifest(Instant sealedAt) {
        byte[] row = new byte[32];
        row[0] = 7;
        byte[] batch = AuditSealManifest.sha256("batch".getBytes(StandardCharsets.UTF_8));
        return new AuditSealManifest(3, 2, 11, 20, Uuid7.generate(), Uuid7.generate(), 10, row,
                AuditSealManifest.GENESIS, batch, sealedAt);
    }

    @Test
    @DisplayName("sealedAt is truncated to microseconds, so the ledger's timestamptz recomputes the same hash")
    void microseconds() {
        AuditSealManifest m = manifest(Instant.parse("2026-05-01T10:00:00.123456789Z"));
        assertThat(m.sealedAt()).isEqualTo(Instant.parse("2026-05-01T10:00:00.123456Z"));
        assertThat(m.canonicalJson()).contains("\"sealedAt\":\"2026-05-01T10:00:00.123456Z\"");
    }

    @Test
    @DisplayName("the object round-trips through JSON and its claimed hash is the hash of the canonical form")
    void roundTrip() throws Exception {
        AuditSealManifest m = manifest(Instant.parse("2026-05-01T10:00:00Z"));
        @SuppressWarnings("unchecked")
        Map<String, Object> json = new ObjectMapper().readValue(m.objectBytes(), Map.class);
        AuditSealManifest.Parsed parsed = AuditSealManifest.parse(json);

        assertThat(parsed.manifest().sameSealAs(m)).isTrue();
        assertThat(parsed.claimedSealHash()).isEqualTo(m.sealHash());
        assertThat(HexFormat.of().formatHex(m.sealHash()))
                .isEqualTo(HexFormat.of().formatHex(AuditSealManifest.sha256(
                        m.canonicalJson().getBytes(StandardCharsets.UTF_8))));
    }

    @Test
    @DisplayName("any field change changes the seal hash")
    void sensitive() {
        Instant at = Instant.parse("2026-05-01T10:00:00Z");
        AuditSealManifest a = manifest(at);
        AuditSealManifest b = new AuditSealManifest(a.shard(), a.sealIndex(), a.fromSeq(), a.toSeq() + 1,
                a.firstEventId(), a.lastEventId(), a.count(), a.lastRowHash(), a.prevSealHash(), a.batchSha256(), at);
        assertThat(b.sealHash()).isNotEqualTo(a.sealHash());
    }

    @Test
    @DisplayName("keys sort in seal order and the batch key carries its range")
    void keys() {
        assertThat(AuditSealManifest.manifestKey("p", 3, 42)).isEqualTo("p/shard-03/000000000042.manifest.json");
        assertThat(AuditSealManifest.batchKey("p", 3, 42, 11, 20))
                .isEqualTo("p/shard-03/000000000042.000000000011-000000000020.batch.json");
    }

    @Test
    @DisplayName("a foreign document is refused")
    void refusesOtherFormats() {
        assertThatThrownBy(() -> AuditSealManifest.parse(Map.of("format", "something-else")))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
