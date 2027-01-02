package com.nexora.meta;

import com.nexora.feed.domain.FeedService;
import com.nexora.feed.domain.RankedHomeContinuationService;
import com.nexora.feed.infrastructure.PullAuthorRepository;
import com.nexora.feed.infrastructure.RankedHomeContinuationStore;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.ratelimit.RateLimiter;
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

class RankedHomeContinuationCapabilityTest {
    @Test void exactEnvironmentSwitchDefaultsFalseAndMetaUsesIndependentBoolean() {
        for (boolean enabled : new boolean[]{false, true}) {
            var properties = PropertiesFixture.defaults();
            try (var context = new AnnotationConfigApplicationContext()) {
                var sources = context.getEnvironment().getPropertySources();
                sources.remove(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
                sources.remove(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
                if (enabled) {
                    sources.addFirst(new MapPropertySource("ranked-home-fixture",
                            Map.of("NEXORA_FEED_RANKED_HOME_CONTINUATION_ENABLED", "true")));
                }
                context.registerBean(FeedService.class, () -> mock(FeedService.class));
                context.registerBean(TimelineEntryRepository.class, () -> mock(TimelineEntryRepository.class));
                context.registerBean(PullAuthorRepository.class, () -> mock(PullAuthorRepository.class));
                var store = mock(RankedHomeContinuationStore.class);
                context.registerBean(RankedHomeContinuationStore.class, () -> store);
                context.registerBean(RateLimiter.class, () -> mock(RateLimiter.class));
                context.registerBean(NexoraProperties.class, () -> properties);
                context.registerBean(Clock.class, Clock::systemUTC);
                context.register(RankedHomeContinuationService.class);
                context.refresh();
                var capability = context.getBean(RankedHomeContinuationService.class);
                assertThat(capability.available()).isEqualTo(enabled);

                var effective = mock(EffectiveLimits.class);
                when(effective.current()).thenReturn(properties.limits());
                var controller = new MetaController(effective, properties, mock(JdbcTemplate.class),
                        mock(StringRedisTemplate.class), Clock.systemUTC(), mock(), mock(), mock(), mock(),
                        mock(), mock(), mock(), new KeyedMessageReplayCapability(false, mock(JdbcTemplate.class)),
                        () -> false, () -> false, () -> false, capability, () -> false);
                var json = new PlatformConfiguration().nexoraObjectMapper().valueToTree(controller.config().getBody());
                assertThat(json.path("capabilities").path("rankedHomeContinuation").isBoolean()).isTrue();
                assertThat(json.path("capabilities").path("rankedHomeContinuation").booleanValue()).isEqualTo(enabled);
                assertThat(json.path("capabilities").path("keyedMessageReplay").booleanValue()).isFalse();
                verifyNoInteractions(store);
            }
        }
    }

    @Test void incompatibleConfiguredRetentionDoesNotAdvertiseBoundedContinuation() {
        var defaults = PropertiesFixture.defaults();
        var base = defaults.feed();
        var properties = mock(NexoraProperties.class);
        when(properties.limits()).thenReturn(defaults.limits());
        when(properties.feed()).thenReturn(new NexoraProperties.Feed(base.fanoutThreshold(), 801,
                base.fanoutBatchSize(), base.pullAuthorLimit(), base.backfillPostsOnFollow(), base.cacheTtl(),
                base.seenMarkerRetention(), base.minFollowedSharePercent(), base.weights()));
        var service = new RankedHomeContinuationService(mock(FeedService.class),mock(TimelineEntryRepository.class),
                mock(PullAuthorRepository.class),mock(RankedHomeContinuationStore.class),mock(RateLimiter.class),
                properties,Clock.systemUTC(),true);
        assertThat(service.available()).isFalse();
    }
}
