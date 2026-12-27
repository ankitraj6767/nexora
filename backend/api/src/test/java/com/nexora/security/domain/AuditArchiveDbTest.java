package com.nexora.security.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.admin.api.AdminAuditTrail;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.platform.storage.ArchiveStorageProperties;
import com.nexora.platform.storage.WriteOnceObjectStore;
import com.nexora.security.infrastructure.AuditSealStore;
import com.nexora.testing.FakeWriteOnceObjectStore;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The off-account archive end to end against real SQL (V1052 on a throwaway PostgreSQL) with a fake archive:
 * sealing, then every tampering the seals exist to expose.
 *
 * <p>Runs only with {@code NEXORA_TEST_PG_URL} set; see {@link ThrowawayPostgres}.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("audit archive: sealing and truncation detection (PostgreSQL)")
class AuditArchiveDbTest {

    private final ObjectMapper objectMapper = new ObjectMapper();
    private final Clock clock = Clock.fixed(Instant.parse("2026-05-01T10:00:00Z"), ZoneOffset.UTC);

    private JdbcTemplate jdbc;
    private AuditSealStore ledger;
    private FakeWriteOnceObjectStore archive;
    private NexoraPrincipal actor;
    private int shard;

    @BeforeEach
    void setUp() {
        jdbc = ThrowawayPostgres.jdbc();
        // Superuser on a throwaway database: the triggers are what make these tables unwritable, so the test
        // switches them off to play the part of an operator with direct access.
        jdbc.execute("ALTER TABLE security_audit_event DISABLE TRIGGER USER");
        jdbc.execute("ALTER TABLE security_audit_seal DISABLE TRIGGER USER");
        jdbc.execute("TRUNCATE security_audit_event, security_audit_seal");
        jdbc.queryForObject("SELECT nexora_ensure_month_partition('security_audit_event', DATE '2026-05-01')",
                String.class);
        jdbc.execute("ALTER TABLE security_audit_event ENABLE TRIGGER USER");
        jdbc.execute("ALTER TABLE security_audit_seal ENABLE TRIGGER USER");
        ledger = new AuditSealStore(jdbc);
        archive = new FakeWriteOnceObjectStore();
        actor = new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        shard = Math.abs(actor.userId().hashCode()) % 16;
    }

    private ArchiveStorageProperties properties(boolean verifyAgainstArchive) {
        return new ArchiveStorageProperties(true, "s3", "archive", null, null, false, null, null,
                "audit-seals/v1", null, null, null, 3, verifyAgainstArchive);
    }

    private AuditWriter writer(boolean verifyAgainstArchive) {
        ObjectProvider<WriteOnceObjectStore> provider =
                new StaticListableBeanFactory(Map.of("archive", archive)).getBeanProvider(WriteOnceObjectStore.class);
        return new AuditWriter(jdbc, objectMapper, clock,
                new AuditSealVerifier(ledger, provider, properties(verifyAgainstArchive), objectMapper));
    }

    private AuditArchiveSealer sealer() {
        @SuppressWarnings("unchecked")
        ObjectProvider<io.micrometer.core.instrument.MeterRegistry> meters =
                org.mockito.Mockito.mock(ObjectProvider.class);
        return new AuditArchiveSealer(ledger, archive, properties(false), objectMapper, clock, meters,
                ThrowawayPostgres.transactions());
    }

    private void audit(int rows) {
        AuditWriter writer = writer(false);
        for (int i = 0; i < rows; i++) {
            writer.record(AuditRecorder.Entry.write(actor, "test.audit.row", "USER", UUID.randomUUID(),
                    null, "row " + i, Map.of("n", i), Map.of("n", i + 1)));
        }
    }

    private void operatorDeletesAuditRowsFrom(long fromSeq) {
        jdbc.execute("ALTER TABLE security_audit_event DISABLE TRIGGER USER");
        jdbc.update("DELETE FROM security_audit_event WHERE shard_key = ? AND sequence_no >= ?", (short) shard,
                fromSeq);
        jdbc.execute("ALTER TABLE security_audit_event ENABLE TRIGGER USER");
    }

    private void operatorDeletesSeal(long sealIndex) {
        jdbc.execute("ALTER TABLE security_audit_seal DISABLE TRIGGER USER");
        jdbc.update("DELETE FROM security_audit_seal WHERE shard_key = ? AND seal_index = ?", (short) shard,
                sealIndex);
        jdbc.execute("ALTER TABLE security_audit_seal ENABLE TRIGGER USER");
    }

    private AdminAuditTrail.SealCheck sealCheck(AdminAuditTrail.ChainVerification result) {
        return result.seals().stream().filter(c -> c.shardKey() == shard).findFirst().orElseThrow();
    }

    @Test
    @DisplayName("exact audit tuple continuation keeps same-time rows under all selected filters")
    void exactAuditSearchThroughTimestampTies() {
        AuditWriter writer = writer(false);
        UUID subject = UUID.randomUUID();
        String action = "test.audit.selected";
        for (int i = 0; i < 5; i++) {
            writer.record(AuditRecorder.Entry.write(actor, action, "USER", UUID.randomUUID(),
                    subject, "selected " + i, Map.of(), Map.of()));
        }
        writer.record(AuditRecorder.Entry.write(actor, action, "USER", UUID.randomUUID(),
                UUID.randomUUID(), "other subject", Map.of(), Map.of()));
        writer.record(AuditRecorder.Entry.write(actor, "test.audit.other-action", "USER", UUID.randomUUID(),
                subject, "other action", Map.of(), Map.of()));
        NexoraPrincipal another = new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        writer.record(AuditRecorder.Entry.write(another, action, "USER", UUID.randomUUID(),
                subject, "other actor", Map.of(), Map.of()));

        Instant at = clock.instant();
        List<AdminAuditTrail.AuditEntry> selected = writer.search(actor.userId(), subject, action,
                at, null, 20);
        assertThat(selected).hasSize(5).allSatisfy(row -> {
            assertThat(row.occurredAt()).isEqualTo(at);
            assertThat(row.actorId()).isEqualTo(actor.userId());
            assertThat(row.targetUserId()).isEqualTo(subject);
            assertThat(row.action()).isEqualTo(action);
        });
        List<AdminAuditTrail.AuditEntry> first = writer.search(actor.userId(), subject, action, at, null, 2);
        assertThat(first).containsExactlyElementsOf(selected.subList(0, 2));
        var boundary = first.getLast();
        // The old timestamp-only request is intentionally unchanged: it excludes the entire boundary time.
        assertThat(writer.search(actor.userId(), subject, action, at, boundary.occurredAt(), 2)).isEmpty();

        List<AdminAuditTrail.AuditEntry> second = writer.search(actor.userId(), subject, action, at,
                boundary.occurredAt(), boundary.id(), 2);
        assertThat(second).containsExactlyElementsOf(selected.subList(2, 4));
        var next = second.getLast();
        List<AdminAuditTrail.AuditEntry> third = writer.search(actor.userId(), subject, action, at,
                next.occurredAt(), next.id(), 2);
        assertThat(third).containsExactlyElementsOf(selected.subList(4, 5));
        List<AdminAuditTrail.AuditEntry> combined = new ArrayList<>(first);
        combined.addAll(second);
        combined.addAll(third);
        assertThat(combined).containsExactlyElementsOf(selected);
        var end = third.getLast();
        assertThat(writer.search(actor.userId(), subject, action, at,
                end.occurredAt(), end.id(), 2)).isEmpty();
    }

    @Test
    @DisplayName("audit id boundary without its timestamp is a validation refusal, never a broad read")
    void auditSearchRejectsUnpairedBoundary() {
        assertThatThrownBy(() -> writer(false).search(actor.userId(), null, null, null, null,
                UUID.randomUUID(), 20)).isInstanceOfSatisfying(NexoraException.class,
                        error -> assertThat(error.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
    }

    @Test
    @DisplayName("seals contiguous batches that chain from the last sealed row hash")
    void seals() {
        audit(7);
        AuditArchiveSealer sealer = sealer();
        sealer.sealAll(); // batch-max-rows is 3: seals 1..3, 4..6, 7..7

        var seals = ledger.all(shard);
        assertThat(seals).extracting(AuditSealStore.SealRecord::fromSeq).containsExactly(1L, 4L, 7L);
        assertThat(seals).extracting(AuditSealStore.SealRecord::toSeq).containsExactly(3L, 6L, 7L);
        assertThat(seals.get(1).prevSealHash()).isEqualTo(seals.get(0).sealHash());
        assertThat(seals.get(0).prevSealHash()).isEqualTo(AuditSealManifest.GENESIS);
        assertThat(archive.objects()).hasSize(6).containsKey("audit-seals/v1/shard-%02d/000000000003.manifest.json"
                .formatted(shard));

        // Nothing new: nothing sealed, nothing written.
        assertThat(sealer.sealNext(shard)).isEqualTo(AuditArchiveSealer.Outcome.NOTHING_TO_SEAL);

        var result = writer(true).verifyChain(null, null);
        assertThat(result.intact()).isTrue();
        assertThat(result.archiveEnabled()).isTrue();
        assertThat(result.archiveCrossChecked()).isTrue();
        assertThat(result.headProtected()).isTrue();
        assertThat(sealCheck(result).status()).isEqualTo("OK");
        assertThat(sealCheck(result).unsealedRows()).isZero();
    }

    @Test
    @DisplayName("the archived manifest recomputes to the ledger's seal hash")
    void manifestMatchesLedger() throws Exception {
        audit(2);
        sealer().sealAll();
        var seal = ledger.latest(shard).orElseThrow();
        @SuppressWarnings("unchecked")
        Map<String, Object> json = objectMapper.readValue(archive.objects().get(seal.manifestKey()), Map.class);
        var parsed = AuditSealManifest.parse(json);
        assertThat(parsed.manifest().sealHash()).isEqualTo(seal.sealHash());
        assertThat(parsed.claimedSealHash()).isEqualTo(seal.sealHash());
        assertThat(AuditSealManifest.sha256(archive.objects().get(seal.batchKey()))).isEqualTo(seal.batchSha256());
    }

    @Test
    @DisplayName("rows removed from the end of a shard are reported as truncation — which the chain alone misses")
    void truncation() {
        audit(5);
        sealer().sealAll();
        operatorDeletesAuditRowsFrom(4);

        var result = writer(false).verifyChain(null, null);

        assertThat(result.intact()).isFalse();
        assertThat(result.breaks()).singleElement()
                .satisfies(b -> assertThat(b.detail()).startsWith("truncated:").contains("seq 3").contains("seq 5"));
        assertThat(sealCheck(result).status()).isEqualTo("TRUNCATED");
        assertThat(result.headProtected()).isFalse();
    }

    @Test
    @DisplayName("a shard rolled back and re-chained past the sealed position is reported as rewritten")
    void rewritten() {
        audit(3);
        sealer().sealAll();
        operatorDeletesAuditRowsFrom(2);
        audit(3); // new rows at seq 2, 3, 4 chain correctly from row 1, so the chain alone is intact

        var result = writer(false).verifyChain(null, null);

        assertThat(sealCheck(result).status()).isEqualTo("REWRITTEN");
        assertThat(result.intact()).isFalse();
    }

    @Test
    @DisplayName("the sealer refuses to notarise a broken chain")
    void refusesBrokenChain() {
        audit(2);
        sealer().sealAll();
        audit(2);
        jdbc.execute("ALTER TABLE security_audit_event DISABLE TRIGGER USER");
        jdbc.update("UPDATE security_audit_event SET prev_hash = ? WHERE shard_key = ? AND sequence_no = 3",
                new byte[32], (short) shard);
        jdbc.execute("ALTER TABLE security_audit_event ENABLE TRIGGER USER");

        assertThatThrownBy(() -> sealer().sealNext(shard)).isInstanceOf(AuditArchiveSealer.SealRefused.class);
        assertThat(ledger.all(shard)).hasSize(1);
    }

    @Test
    @DisplayName("a deleted ledger row is caught by the archive cross-check")
    void ledgerRollbackCaughtByArchive() {
        audit(4);
        sealer().sealAll(); // seals 1..3 and 4..4
        operatorDeletesSeal(2);

        var result = writer(true).verifyChain(null, null);

        assertThat(sealCheck(result).status()).isEqualTo("ARCHIVE_MISMATCH");
        assertThat(sealCheck(result).detail()).contains("seal 2, which the ledger does not");
        assertThat(result.headProtected()).isFalse();
    }

    @Test
    @DisplayName("a crash between archive write and ledger insert is adopted, not re-sealed")
    void crashRecovery() {
        audit(2);
        sealer().sealAll();
        operatorDeletesSeal(1); // indistinguishable from the insert never having happened

        assertThat(sealer().sealNext(shard)).isEqualTo(AuditArchiveSealer.Outcome.ADOPTED);
        assertThat(ledger.all(shard)).hasSize(1);
        assertThat(writer(true).verifyChain(null, null).headProtected()).isTrue();
    }

    @Test
    @DisplayName("ledger and audit rows both rolled back: the archive refuses the re-seal as a conflict")
    void rollbackOfBothIsAConflict() {
        audit(4);
        sealer().sealAll();
        operatorDeletesSeal(2);
        operatorDeletesAuditRowsFrom(4);
        audit(1); // a different row 4

        assertThatThrownBy(() -> sealer().sealNext(shard)).isInstanceOf(AuditArchiveSealer.SealConflict.class)
                .hasMessageContaining("AUDIT ARCHIVE CONFLICT");
    }

    @Test
    @DisplayName("a write-only archive principal yields ledger checks and headProtected=false, never a fake pass")
    void writeOnlyPrincipal() {
        audit(2);
        sealer().sealAll();
        archive.setReadable(false);

        var result = writer(true).verifyChain(null, null);

        assertThat(result.intact()).isTrue();
        assertThat(result.archiveCrossChecked()).isFalse();
        assertThat(result.headProtected()).isFalse();
        assertThat(sealCheck(result).status()).isEqualTo("OK");
    }

    @Test
    @DisplayName("the seal ledger refuses UPDATE and DELETE")
    void ledgerIsAppendOnly() {
        audit(1);
        sealer().sealAll();
        assertThatThrownBy(() -> jdbc.update("DELETE FROM security_audit_seal"))
                .rootCause().hasMessageContaining("security_audit_seal is append-only; DELETE is not permitted");
        assertThat(jdbc.queryForObject("SELECT nexora_append_only_policy('security_audit_seal')", String.class))
                .isEqualTo("INSERT_ONLY");
    }
}
