package com.nexora.media.infrastructure;

import com.nexora.platform.id.Uuid7;
import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.storage.ObjectStoragePort;
import com.nexora.testing.InMemoryObjectStorage;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

@DisplayName("media erasure: rows and both buckets")
class MediaAccountErasureTest {

    private final TableEraser eraser = Mockito.mock(TableEraser.class);
    private final InMemoryObjectStorage storage = new InMemoryObjectStorage();
    private final MediaAccountErasure erasure =
            new MediaAccountErasure(eraser, storage, PropertiesFixture.defaults());

    @Test
    void deletesTheAccountsObjectsFromUploadsAndMedia() {
        UUID user = Uuid7.generate();
        UUID other = Uuid7.generate();
        when(eraser.eraseBy("media_asset", "owner_id", user)).thenReturn(2);
        storage.put("nexora-uploads", user + "/a/original.jpg", new byte[] {1});
        storage.put("nexora-media", user + "/a/thumb.jpg", new byte[] {2});
        storage.put("nexora-media", other + "/b/thumb.jpg", new byte[] {3});

        erasure.erase(user);

        assertThat(storage.get("nexora-uploads", user + "/a/original.jpg")).isEmpty();
        assertThat(storage.get("nexora-media", user + "/a/thumb.jpg")).isEmpty();
        assertThat(storage.get("nexora-media", other + "/b/thumb.jpg")).isPresent();
    }

    @Test
    void aLeftoverObjectFailsTheParticipant() {
        UUID user = Uuid7.generate();
        ObjectStoragePort stubborn = Mockito.mock(ObjectStoragePort.class);
        when(stubborn.deletePrefix(anyString(), anyString())).thenReturn(0);
        when(stubborn.listPrefix(anyString(), anyString(), anyInt()))
                .thenReturn(List.of(user + "/a/thumb.jpg"));
        MediaAccountErasure failing = new MediaAccountErasure(eraser, stubborn, PropertiesFixture.defaults());

        assertThatThrownBy(() -> failing.erase(user))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Objects remain");
    }
}
