package com.nexora.meta;

import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.search.domain.PeopleSearchContinuationService;
import com.nexora.search.domain.SearchService;
import com.nexora.search.infrastructure.PeopleSearchContinuationStore;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Clock;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class PeopleSearchContinuationCapabilityTest {
    @Test void exactEnvironmentSwitchDefaultsFalseAndMetaUsesIndependentBoolean() {
        for (boolean enabled : new boolean[]{false, true}) {
            try (var context = new AnnotationConfigApplicationContext()) {
                var sources = context.getEnvironment().getPropertySources();
                sources.remove(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
                sources.remove(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
                if (enabled) {
                    sources.addFirst(new MapPropertySource("people-search-fixture",
                            Map.of("NEXORA_SEARCH_PEOPLE_CONTINUATION_ENABLED", "true")));
                }
                var store = mock(PeopleSearchContinuationStore.class);
                context.registerBean(SearchService.class, () -> mock(SearchService.class));
                context.registerBean(PeopleSearchContinuationStore.class, () -> store);
                context.registerBean(Clock.class, Clock::systemUTC);
                context.register(PeopleSearchContinuationService.class);
                context.refresh();
                var capability = context.getBean(PeopleSearchContinuationService.class);
                assertThat(capability.available()).isEqualTo(enabled);
                var properties = PropertiesFixture.defaults();
                var effective = mock(EffectiveLimits.class);
                when(effective.current()).thenReturn(properties.limits());
                var controller = new MetaController(effective, properties, mock(JdbcTemplate.class),
                        mock(StringRedisTemplate.class), Clock.systemUTC(), mock(), mock(), mock(), mock(),
                        mock(), mock(), mock(), new KeyedMessageReplayCapability(false, mock(JdbcTemplate.class)),
                        () -> false, () -> false, () -> false, () -> false, capability);
                var json = new PlatformConfiguration().nexoraObjectMapper().valueToTree(controller.config().getBody());
                assertThat(json.path("capabilities").path("peopleSearchContinuation").isBoolean()).isTrue();
                assertThat(json.path("capabilities").path("peopleSearchContinuation").booleanValue()).isEqualTo(enabled);
                assertThat(json.path("capabilities").path("rankedHomeContinuation").booleanValue()).isFalse();
                verifyNoInteractions(store);
            }
        }
    }
}
