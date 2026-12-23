package com.nexora.users.infrastructure;

import com.nexora.platform.id.Uuid7;
import com.nexora.platform.persistence.TableEraser;
import com.nexora.testing.InMemoryObjectStorage;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

@DisplayName("user settings erasure: export archives")
class UserSettingsAccountErasureTest {

    @Test
    void deletesExportArchivesUnderTheAccountPrefix() {
        TableEraser eraser = Mockito.mock(TableEraser.class);
        InMemoryObjectStorage storage = new InMemoryObjectStorage();
        UserSettingsAccountErasure erasure =
                new UserSettingsAccountErasure(eraser, storage, PropertiesFixture.defaults());
        UUID user = Uuid7.generate();
        UUID other = Uuid7.generate();
        when(eraser.eraseBy(anyString(), anyString(), any())).thenReturn(1);
        when(eraser.eraseByParent(anyString(), anyString(), anyString(), anyString(), anyString(), any()))
                .thenReturn(1);
        storage.put("nexora-exports", user + "/req/export.zip", new byte[] {1, 2, 3});
        storage.put("nexora-exports", other + "/req/export.zip", new byte[] {4});

        erasure.erase(user);

        assertThat(storage.get("nexora-exports", user + "/req/export.zip")).isEmpty();
        assertThat(storage.get("nexora-exports", other + "/req/export.zip")).isPresent();
    }
}
