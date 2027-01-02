package com.nexora.meta;

import com.nexora.platform.config.EffectiveLimits;
import com.nexora.search.api.SearchAvailability;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;

/** {@code GET /api/v1/meta/status} lists {@code search} in {@code degraded} exactly while SearchHealth says so. */
@DisplayName("meta: status reports search degradation")
class MetaControllerStatusTest {

    private final AtomicBoolean searchDegraded = new AtomicBoolean();
    private final ObjectProvider<SearchAvailability> search = Mockito.mock();

    private MetaController controller() {
        SearchAvailability availability = searchDegraded::get;
        when(search.getIfAvailable()).thenReturn(availability);
        return new MetaController(Mockito.mock(EffectiveLimits.class), PropertiesFixture.defaults(),
                Mockito.mock(JdbcTemplate.class), Mockito.mock(StringRedisTemplate.class),
                Clock.fixed(Instant.parse("2026-09-01T10:00:00Z"), ZoneOffset.UTC),
                Mockito.mock(), Mockito.mock(), Mockito.mock(),
                Mockito.mock(com.nexora.media.api.AttachmentLimits.class), Mockito.mock(), search, Mockito.mock(), new KeyedMessageReplayCapability(false, Mockito.mock()), () -> false, () -> false, () -> false, () -> false, () -> false);
    }

    @Test
    void searchIsListedOnlyWhileDegraded() {
        MetaController controller = controller();

        assertThat(controller.status().getBody().degraded()).doesNotContain("search");

        searchDegraded.set(true);
        assertThat(controller.status().getBody().degraded()).contains("search");
        assertThat(controller.status().getBody().readOnly()).isFalse();
    }
}
