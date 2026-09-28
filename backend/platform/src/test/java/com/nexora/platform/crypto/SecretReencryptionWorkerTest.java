package com.nexora.platform.crypto;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionOperations;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("secret re-encryption worker")
class SecretReencryptionWorkerTest {

    private static final SealedColumn TOTP = new SealedColumn("auth_mfa_totp", "user_id", "secret_encrypted");
    private static final byte[] OLD = filled(1);
    private static final byte[] NEW = filled(2);

    @Test
    @DisplayName("re-seals every row onto the active key across several batches, and a second pass is a no-op")
    void convertsRowsIdempotently() {
        SecretBox before = new SecretBox(Map.of(SecretBox.LEGACY_KEY_ID, OLD), SecretBox.LEGACY_KEY_ID);
        SecretBox after = new SecretBox(Map.of(SecretBox.LEGACY_KEY_ID, OLD, "2026q3", NEW), "2026q3");
        FakeStore store = new FakeStore();
        int rows = SecretReencryptionWorker.BATCH * 2 + 7;
        for (int i = 0; i < rows; i++) {
            store.rows.put(new UUID(0, i), before.encrypt(("seed-" + i).getBytes(StandardCharsets.UTF_8)));
        }
        SecretReencryptionWorker worker = worker(after, store);

        SecretReencryptionWorker.Result first = worker.runPass();

        assertThat(first.scanned()).isEqualTo(rows);
        assertThat(first.resealed()).isEqualTo(rows);
        assertThat(first.failed()).isZero();
        store.rows.forEach((id, value) -> {
            assertThat(after.keyIdOf(value)).isEqualTo("2026q3");
            assertThat(new String(after.decrypt(value), StandardCharsets.UTF_8))
                    .isEqualTo("seed-" + (int) ((UUID) id).getLeastSignificantBits());
        });

        SecretReencryptionWorker.Result second = worker.runPass();
        assertThat(second.resealed()).isZero();
        assertThat(second.alreadyCurrent()).isEqualTo(rows);
    }

    @Test
    @DisplayName("a row it cannot open is counted and left untouched, and the rest still convert")
    void unknownKeyRowIsLeftAlone() {
        SecretBox retiredWriter = new SecretBox(Map.of(SecretBox.LEGACY_KEY_ID, OLD, "retired", filled(3)), "retired");
        SecretBox box = new SecretBox(Map.of(SecretBox.LEGACY_KEY_ID, OLD, "2026q3", NEW), "2026q3");
        SecretBox legacyWriter = new SecretBox(Map.of(SecretBox.LEGACY_KEY_ID, OLD), SecretBox.LEGACY_KEY_ID);
        FakeStore store = new FakeStore();
        byte[] orphan = retiredWriter.encrypt("x".getBytes(StandardCharsets.UTF_8));
        store.rows.put(new UUID(0, 1), orphan);
        store.rows.put(new UUID(0, 2), legacyWriter.encrypt("y".getBytes(StandardCharsets.UTF_8)));

        SecretReencryptionWorker.Result result = worker(box, store).runPass();

        assertThat(result.failed()).isEqualTo(1);
        assertThat(result.resealed()).isEqualTo(1);
        assertThat(store.rows.get(new UUID(0, 1))).isEqualTo(orphan);
    }

    @Test
    @DisplayName("a row changed underneath the pass keeps its new value")
    void compareAndSwapLosesToAConcurrentWrite() {
        SecretBox legacyWriter = new SecretBox(Map.of(SecretBox.LEGACY_KEY_ID, OLD), SecretBox.LEGACY_KEY_ID);
        SecretBox box = new SecretBox(Map.of(SecretBox.LEGACY_KEY_ID, OLD, "2026q3", NEW), "2026q3");
        FakeStore store = new FakeStore();
        UUID id = new UUID(0, 1);
        store.rows.put(id, legacyWriter.encrypt("old".getBytes(StandardCharsets.UTF_8)));
        byte[] reEnrolled = box.encrypt("new".getBytes(StandardCharsets.UTF_8));
        store.beforeReplace = () -> store.rows.put(id, reEnrolled);

        SecretReencryptionWorker.Result result = worker(box, store).runPass();

        assertThat(result.raced()).isEqualTo(1);
        assertThat(store.rows.get(id)).isEqualTo(reEnrolled);
    }

    // ------------------------------------------------------------------ fakes

    private static SecretReencryptionWorker worker(SecretBox box, FakeStore store) {
        return new SecretReencryptionWorker(box, List.of(TOTP), store, TransactionOperations.withoutTransaction(),
                new SimpleMeterRegistry());
    }

    private static byte[] filled(int value) {
        byte[] key = new byte[32];
        Arrays.fill(key, (byte) value);
        return key;
    }

    /** Rows keyed by id in id order, which is what the keyset relies on. */
    private static final class FakeStore implements SealedRowStore {

        final TreeMap<UUID, byte[]> rows = new TreeMap<>();
        Runnable beforeReplace = () -> { };

        @Override
        public List<Row> page(SealedColumn column, Object afterId, int limit) {
            List<Row> out = new ArrayList<>();
            for (Map.Entry<UUID, byte[]> entry : (afterId == null ? rows : rows.tailMap((UUID) afterId, false))
                    .entrySet()) {
                if (out.size() == limit) {
                    break;
                }
                out.add(new Row(entry.getKey(), entry.getValue().clone()));
            }
            return out;
        }

        @Override
        public boolean replace(SealedColumn column, Object id, byte[] expected, byte[] replacement) {
            beforeReplace.run();
            if (!Arrays.equals(rows.get((UUID) id), expected)) {
                return false;
            }
            rows.put((UUID) id, replacement);
            return true;
        }
    }
}
