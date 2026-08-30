package com.nexora.platform.observability;

import com.nexora.platform.web.RequestContext;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import io.micrometer.observation.Observation;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The cardinality controls in {@link ObservabilityConfiguration}, and {@link RequestIdSpanHandler}.
 *
 * <h2>Why this is worth testing</h2>
 * Tagging a metric with a request or user id is the most common way an observability change causes an
 * outage: Prometheus keeps one time series per distinct label combination, so a per-request tag is
 * unbounded growth that ends with the metrics backend out of memory. It also looks completely reasonable
 * in review, which is why the protection is mechanical rather than a convention.
 */
class ObservabilityConfigurationTest {

    private MeterRegistry registry;

    @BeforeEach
    void setUp() {
        registry = new SimpleMeterRegistry();
        registry.config().meterFilter(new ObservabilityConfiguration().cardinalityGuard());
    }

    @AfterEach
    void clearContext() {
        RequestContext.clear();
    }

    @Nested
    @DisplayName("forbidden metric tags are stripped")
    class ForbiddenTags {

        @ParameterizedTest
        @ValueSource(strings = {
                "requestId", "request_id",
                "userId", "user_id", "actorId", "sessionId", "deviceId",
                "postId", "commentId", "conversationId", "messageId",
                "handle", "email", "phone", "ip",
                "traceId", "spanId", "cursor", "query",
        })
        void anUnboundedTagNeverReachesTheRegistry(String forbidden) {
            Counter.builder("nexora_test_total").tag(forbidden, UUID.randomUUID().toString())
                    .register(registry).increment();

            assertThat(registry.find("nexora_test_total").counter()).isNotNull();
            assertThat(registry.find("nexora_test_total").counter().getId().getTag(forbidden))
                    .as("%s must have been stripped", forbidden)
                    .isNull();
        }

        @Test
        @DisplayName("the metric survives — a stripped tag is better than a lost signal")
        void theMeterItselfIsKept() {
            // Rejecting the whole meter would lose the measurement. Losing one tag leaves something
            // usable, and the measurement is normally the more valuable of the two.
            Counter.builder("nexora_posts_created_total")
                    .tag("userId", UUID.randomUUID().toString())
                    .tag("audience", "PUBLIC")
                    .register(registry).increment();

            Counter counter = registry.find("nexora_posts_created_total").counter();
            assertThat(counter).isNotNull();
            assertThat(counter.count()).isEqualTo(1.0d);
            assertThat(counter.getId().getTag("audience"))
                    .as("the legitimate low-cardinality tag must be preserved")
                    .isEqualTo("PUBLIC");
        }

        @Test
        void twoRequestsWithDifferentIdsCollapseToOneSeries() {
            // The actual property: without stripping these would be two series, and with a million
            // requests, a million.
            Counter.builder("nexora_requests_total").tag("requestId", "a-request-id-1")
                    .register(registry).increment();
            Counter.builder("nexora_requests_total").tag("requestId", "a-request-id-2")
                    .register(registry).increment();

            assertThat(registry.find("nexora_requests_total").counters()).hasSize(1);
            assertThat(registry.find("nexora_requests_total").counter().count()).isEqualTo(2.0d);
        }

        @Test
        void legitimateTagsAreUntouched() {
            Counter.builder("nexora_cache_operations_total")
                    .tag("namespace", "PROFILE")
                    .tag("outcome", "HIT")
                    .register(registry).increment();

            Counter counter = registry.find("nexora_cache_operations_total").counter();
            assertThat(counter.getId().getTag("namespace")).isEqualTo("PROFILE");
            assertThat(counter.getId().getTag("outcome")).isEqualTo("HIT");
        }
    }

    @Nested
    @DisplayName("the series cap backstop")
    class SeriesCap {

        @Test
        @DisplayName("an unforeseen unbounded tag is capped rather than allowed to grow forever")
        void growthIsCapped() {
            // The deny-list cannot know about an identifier nobody has invented yet. This is the
            // backstop: it converts an outage into a gap in one dashboard.
            for (int i = 0; i < 10_050; i++) {
                Counter.builder("nexora_unbounded_total")
                        .tag("somethingNobodyListed", "value-" + i)
                        .register(registry).increment();
            }

            assertThat(registry.find("nexora_unbounded_total").counters())
                    .hasSizeLessThanOrEqualTo(10_000);
        }

        @Test
        void aWellBehavedMetricIsNeverCapped() {
            for (int i = 0; i < 500; i++) {
                Counter.builder("nexora_bounded_total").tag("status", String.valueOf(i % 5))
                        .register(registry).increment();
            }
            assertThat(registry.find("nexora_bounded_total").counters()).hasSize(5);
        }
    }

    @Nested
    @DisplayName("correlation id on spans")
    class SpanAttributes {

        private final RequestIdSpanHandler handler = new RequestIdSpanHandler();

        @Test
        @DisplayName("the request id is a HIGH cardinality key, so it reaches spans and not metrics")
        void requestIdIsHighCardinality() {
            // This assertion is the class's entire reason for existing. addLowCardinalityKeyValue would
            // put the id on every metric derived from the observation.
            RequestContext.setRequestId("018f5b7c-req");
            Observation.Context context = new Observation.Context();

            handler.onStart(context);

            assertThat(context.getHighCardinalityKeyValues())
                    .anySatisfy(kv -> {
                        assertThat(kv.getKey()).isEqualTo("nexora.request_id");
                        assertThat(kv.getValue()).isEqualTo("018f5b7c-req");
                    });
            assertThat(context.getLowCardinalityKeyValues())
                    .as("nothing this handler adds may become a metric tag")
                    .isEmpty();
        }

        @Test
        @DisplayName("the '-' sentinel from outside a request is not attached")
        void theOutsideRequestSentinelIsSkipped() {
            // RequestContext.requestId() returns "-" rather than null in a worker. Attaching it would put
            // an attribute on every worker span that looks like an id and correlates with nothing.
            Observation.Context context = new Observation.Context();

            handler.onStart(context);

            assertThat(context.getHighCardinalityKeyValues())
                    .noneSatisfy(kv -> assertThat(kv.getKey()).isEqualTo("nexora.request_id"));
        }

        @Test
        void theConcreteRouteIsAttachedWhenPresent() {
            RequestContext.setRequestId("018f5b7c-req");
            RequestContext.setRoute("GET /api/v1/posts/018f5b7c-0000-7000-8000-00000000000a");
            Observation.Context context = new Observation.Context();

            handler.onStart(context);

            assertThat(context.getHighCardinalityKeyValues())
                    .anySatisfy(kv -> assertThat(kv.getKey()).isEqualTo("nexora.route"));
        }

        @Test
        @DisplayName("the span key is namespaced, so it cannot collide with an OTel convention")
        void keysAreNamespaced() {
            // An unprefixed request_id sits in the namespace OpenTelemetry reserves for semantic
            // conventions, where a backend may reinterpret it.
            assertThat(RequestIdSpanHandler.REQUEST_ID_KEY).startsWith("nexora.");
            assertThat(RequestIdSpanHandler.ROUTE_KEY).startsWith("nexora.");
        }

        @Test
        void everyObservationIsCovered() {
            // Not narrowed to HTTP: the outbox-drain hop is the hardest one to follow by hand and is
            // exactly where the carried-over correlation id earns its place.
            assertThat(handler.supportsContext(new Observation.Context())).isTrue();
        }
    }
}
