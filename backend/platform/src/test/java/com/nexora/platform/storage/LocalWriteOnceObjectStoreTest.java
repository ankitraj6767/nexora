package com.nexora.platform.storage;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("write-once object store (local)")
class LocalWriteOnceObjectStoreTest {

    @TempDir
    Path root;

    @Test
    @DisplayName("creates once, refuses the second write without changing the object")
    void createOnly() {
        LocalWriteOnceObjectStore store = new LocalWriteOnceObjectStore(root);
        byte[] first = "first".getBytes(StandardCharsets.UTF_8);

        assertThat(store.putIfAbsent("a/b.json", first, "application/json"))
                .isEqualTo(WriteOnceObjectStore.PutOutcome.CREATED);
        assertThat(store.putIfAbsent("a/b.json", "second".getBytes(StandardCharsets.UTF_8), "application/json"))
                .isEqualTo(WriteOnceObjectStore.PutOutcome.ALREADY_EXISTS);
        assertThat(store.read("a/b.json", 100)).hasValue(first);
        assertThat(store.read("a/missing.json", 100)).isEmpty();
    }

    @Test
    @DisplayName("refuses a key that escapes the root, and an object over the read bound")
    void bounds() {
        LocalWriteOnceObjectStore store = new LocalWriteOnceObjectStore(root);
        assertThatThrownBy(() -> store.putIfAbsent("../escape", new byte[1], "x"))
                .isInstanceOf(IllegalArgumentException.class);
        store.putIfAbsent("big", new byte[10], "x");
        assertThatThrownBy(() -> store.read("big", 5)).isInstanceOf(IllegalStateException.class);
    }

    @Test
    @DisplayName("archive properties default to disabled, s3 and an hourly interval")
    void defaults() {
        ArchiveStorageProperties p = new ArchiveStorageProperties(false, null, null, null, null, false, null, null,
                "/audit/", null, null, null, null, false);
        assertThat(p.enabled()).isFalse();
        assertThat(p.provider()).isEqualTo("s3");
        assertThat(p.prefix()).isEqualTo("audit");
        assertThat(p.interval()).hasHours(1);
        assertThat(p.batchMaxRows()).isEqualTo(5_000);
        assertThat(p.staticCredentials()).isFalse();
    }
}
