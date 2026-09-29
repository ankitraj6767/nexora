package com.nexora.profiles.infrastructure;

import com.nexora.platform.cache.CacheKey;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.persistence.TableEraser;
import com.nexora.profiles.domain.ProfileCache;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;

/**
 * Erasing the profile row also drops the cached projection built from it, loudly, so the erased bio and avatar are
 * not served from Redis for the rest of the {@code PROFILE} TTL.
 */
@DisplayName("profiles: account erasure evicts the profile cache")
class ProfileAccountErasureCacheTest {

    private static final UUID USER = Uuid7.generate();

    private final TableEraser eraser = Mockito.mock(TableEraser.class);
    private final CachePort cache = Mockito.mock(CachePort.class);
    private final ProfileAccountErasure erasure = new ProfileAccountErasure(eraser, new ProfileCache(cache));

    @Test
    void erasureEvictsTheProjection() {
        erasure.erase(USER);

        verify(eraser).eraseBy("profiles_profile", "user_id", USER);
        verify(cache).evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(USER)));
    }

    @Test
    void aFailedEvictionFailsTheStepSoTheSagaRetries() {
        doThrow(new CachePort.CacheEvictionFailedException("down", null))
                .when(cache).evictAll(eq(CacheNamespace.PROFILE), any());

        assertThatThrownBy(() -> erasure.erase(USER))
                .isInstanceOf(CachePort.CacheEvictionFailedException.class);
    }
}
