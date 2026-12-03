package com.nexora.platform;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.MapperFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.nexora.platform.cache.CacheKey;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.InMemoryCache;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.platform.realtime.RealtimeNotice;
import com.nexora.platform.realtime.RedisRealtimeBus;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.http.converter.autoconfigure.HttpMessageConvertersAutoConfiguration;
import org.springframework.boot.jackson.autoconfigure.JacksonAutoConfiguration;
import org.springframework.boot.test.context.runner.WebApplicationContextRunner;
import org.springframework.boot.webmvc.autoconfigure.WebMvcAutoConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class PlatformWireJsonCompatibilityTest {
    private static final UUID ID = UUID.fromString("00000000-0000-4000-8000-000000000001");
    private static final Instant AT = Instant.parse("2030-02-03T04:05:06Z");
    private static final Clock CLOCK = Clock.fixed(AT, ZoneOffset.UTC);
    private static final String PROBE_PATH = "/fixture-json";
    private static final String VALID = """
            {"occurredAt":"2030-02-03T04:05:06Z","elapsed":"PT5S","kind":"PLAIN"}
            """;
    private final ObjectMapper mapper = new PlatformConfiguration().nexoraObjectMapper();

    @Test
    void preservesMapperFlagsAndInstallsOnlyTheExplicitTimeModule() {
        assertThat(mapper.getRegisteredModuleIds()).containsExactly(new JavaTimeModule().getTypeId());
        assertThat(mapper.getSerializationConfig().getTimeZone().getID()).isEqualTo("UTC");
        assertThat(mapper.getDeserializationConfig().getTimeZone().getID()).isEqualTo("UTC");
        assertThat(mapper.getSerializationConfig().getDefaultPropertyInclusion())
                .isEqualTo(JsonInclude.Value.construct(JsonInclude.Include.NON_NULL, JsonInclude.Include.NON_NULL));
        assertThat(mapper.isEnabled(MapperFeature.DEFAULT_VIEW_INCLUSION)).isFalse();
        assertThat(mapper.isEnabled(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)).isTrue();
        assertThat(mapper.isEnabled(DeserializationFeature.READ_UNKNOWN_ENUM_VALUES_AS_NULL)).isFalse();
        assertThat(mapper.isEnabled(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)).isFalse();
        assertThat(mapper.isEnabled(SerializationFeature.WRITE_DURATIONS_AS_TIMESTAMPS)).isFalse();
    }

    @Test
    void selectedMvcConverterKeepsTheTypedRequestAndResponseContract() {
        new WebApplicationContextRunner()
                .withConfiguration(AutoConfigurations.of(JacksonAutoConfiguration.class,
                        HttpMessageConvertersAutoConfiguration.class, WebMvcAutoConfiguration.class))
                .withPropertyValues("spring.http.converters.preferred-json-mapper=jackson2")
                .withBean(ObjectMapper.class, () -> mapper)
                .withUserConfiguration(ProbeConfiguration.class)
                .run(context -> {
                    assertThat(context.getBean(ObjectMapper.class)).isSameAs(mapper);
                    var mvc = MockMvcBuilders.webAppContextSetup(context).build();
                    var accepted = mvc.perform(post(PROBE_PATH).contentType(MediaType.APPLICATION_JSON)
                                    .content(VALID))
                            .andExpect(status().isOk())
                            .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                            .andReturn();
                    assertThat(mapper.readTree(accepted.getResponse().getContentAsByteArray()))
                            .isEqualTo(mapper.readTree(VALID));
                    mvc.perform(post(PROBE_PATH).contentType(MediaType.APPLICATION_JSON)
                                    .content(VALID.replace("\"kind\"", "\"additionalSample\":\"note\",\"kind\"")))
                            .andExpect(status().isBadRequest());
                    mvc.perform(post(PROBE_PATH).contentType(MediaType.APPLICATION_JSON)
                                    .content(VALID.replace("PLAIN", "FUTURE")))
                            .andExpect(status().isBadRequest());
                });
    }

    @Test
    void roundTripsTheSameTypedValueThroughTheExistingLocalCacheConsumer() throws Exception {
        var key = CacheKey.of("json-compatibility-fixture");
        var cache = new InMemoryCache(mapper, CLOCK);
        var fixture = mapper.readValue(VALID, WireFixture.class);
        cache.put(CacheNamespace.PROFILE, key, fixture);
        assertThat(cache.get(CacheNamespace.PROFILE, key, WireFixture.class)).contains(fixture);
    }

    @Test
    void existingOutboxAndRealtimeConsumersKeepTheirWrittenJsonShape() throws Exception {
        var outbox = mock(OutboxEventRepository.class);
        var publisher = new DomainEventPublisher(outbox, mapper, CLOCK);
        boolean transactionWasActive = TransactionSynchronizationManager.isActualTransactionActive();
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            publisher.publish(new FixtureEvent(ID, ID, AT, null));
        } finally {
            TransactionSynchronizationManager.setActualTransactionActive(transactionWasActive);
        }
        var row = ArgumentCaptor.forClass(OutboxEvent.class);
        verify(outbox).save(row.capture());
        var event = mapper.readTree(row.getValue().getPayload());
        assertThat(event.path("occurredAt").asText()).isEqualTo("2030-02-03T04:05:06Z");
        assertThat(event.has("optional")).isFalse();

        var redis = mock(StringRedisTemplate.class);
        var bus = new RedisRealtimeBus(redis, mapper, new SimpleMeterRegistry());
        var frame = new RealtimeNotice("FIXTURE", "private-fixture", null, ID, Map.of("at", AT));
        bus.publish(frame);
        var frameJson = ArgumentCaptor.forClass(String.class);
        verify(redis).convertAndSend(eq(RealtimeBus.topic(frame.channel())), frameJson.capture());
        assertThat(mapper.readTree(frameJson.getValue()).has("subjectId")).isFalse();
        assertThat(mapper.readValue(frameJson.getValue(), RealtimeNotice.class).actorId()).isEqualTo(ID);
        assertThat(mapper.readTree(frameJson.getValue()).path("data").path("at").asText())
                .isEqualTo("2030-02-03T04:05:06Z");
    }

    public enum Kind { PLAIN }

    public record WireFixture(Instant occurredAt, Duration elapsed, Kind kind, String optional) {
    }

    public record FixtureEvent(UUID eventId, UUID aggregateId, Instant occurredAt, String optional)
            implements DomainEvent {
        @Override public String eventType() { return "fixture.WireChecked"; }
        @Override public String aggregateType() { return "fixture"; }
    }

    @Configuration(proxyBeanMethods = false)
    static class ProbeConfiguration {
        @Bean
        ProbeController probeController() {
            return new ProbeController();
        }
    }

    @RestController
    static class ProbeController {
        @PostMapping(PROBE_PATH)
        WireFixture echo(@RequestBody WireFixture body) {
            return body;
        }
    }
}
