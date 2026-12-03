package com.nexora.platform.observability;

import com.nexora.platform.config.NexoraProperties;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.config.MeterFilter;
import io.micrometer.core.instrument.config.MeterFilterReply;
import io.micrometer.core.instrument.Meter;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.micrometer.metrics.autoconfigure.MeterRegistryCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.time.Duration;

/**
 * Metrics and tracing wiring.
 *
 * <h2>The one rule this file exists to enforce</h2>
 * <b>A correlation id belongs on a span and in a log line. It must never become a metric tag.</b>
 *
 * <p>Prometheus stores one time series per distinct combination of label values. Adding {@code requestId}
 * as a tag therefore creates one series per request, forever — a few thousand requests a second becomes
 * millions of series, and the failure is not a slow dashboard but the metrics backend running out of
 * memory and taking every other signal down with it. This is the single most common way a well-meant
 * observability change causes an outage, and it looks entirely reasonable in review.
 *
 * <p>Micrometer already draws this distinction and it is worth using rather than reinventing:
 * {@code lowCardinalityKeyValues} become metric tags, {@code highCardinalityKeyValues} go only to spans.
 * {@link RequestIdSpanHandler} puts the correlation id in the second bucket, so the join between a trace
 * and a log line exists without any of it reaching Prometheus.
 *
 * <h2>Defence in depth on cardinality</h2>
 * {@link #cardinalityGuard()} caps how many distinct series any one metric name may create and drops the
 * rest. It is not a substitute for tagging things correctly — a dropped metric is a lost signal — but it
 * converts "somebody tagged a user id" from an outage into a gap in one dashboard plus a warning.
 */
@Configuration
public class ObservabilityConfiguration {

    private static final Logger log = LoggerFactory.getLogger(ObservabilityConfiguration.class);

    /**
     * Ceiling on distinct tag combinations per metric name.
     *
     * <p>Generous for anything correctly tagged: the largest legitimate metric here is
     * {@code http.server.requests}, which is {@code method × uri-template × status × outcome} and lands in
     * the low hundreds. Ten thousand is far above that and far below the point where a registry is in
     * trouble, so it separates "correctly tagged" from "accidentally unbounded" without needing to be
     * precise.
     */
    private static final int MAX_SERIES_PER_METRIC = 10_000;

    /**
     * Tag keys that must never appear on a metric.
     *
     * <p>Each one is unbounded in practice. Listed explicitly rather than inferred, because a heuristic
     * ("looks like a UUID") both misses cases and rejects legitimate ones — and because a named list is
     * something a reviewer can add to when they invent a new identifier.
     */
    private static final java.util.Set<String> FORBIDDEN_METRIC_TAGS = java.util.Set.of(
            "requestId", "request_id",
            "userId", "user_id", "actorId", "actor_id",
            "sessionId", "session_id",
            "deviceId", "device_id",
            "postId", "post_id", "commentId", "comment_id",
            "conversationId", "conversation_id", "messageId", "message_id",
            "handle", "email", "phone", "ip", "ipAddress",
            "traceId", "trace_id", "spanId", "span_id",
            "cursor", "query", "q");

    /**
     * Tags every metric with what produced it.
     *
     * <p>Low cardinality by construction: there are three deployables and a handful of environments. This
     * is what lets one Grafana dashboard serve api, realtime and workers instead of three copies.
     */
    @Bean
    public MeterRegistryCustomizer<MeterRegistry> commonTags(
            NexoraProperties properties,
            @org.springframework.beans.factory.annotation.Value("${spring.application.name:unknown}")
            String applicationName) {
        // The deployable's name comes from spring.application.name rather than from branding: branding is
        // the product ("Nexora"), and all three processes share it, so tagging with it would make api,
        // realtime and workers indistinguishable — which is the one thing this tag exists to do.
        String environment = properties.env().name().toLowerCase(java.util.Locale.ROOT);
        log.info("Metrics: common tags service={} environment={}", applicationName, environment);
        return registry -> registry.config().commonTags(
                "service", applicationName,
                "environment", environment);
    }

    /**
     * Refuses forbidden tag keys and caps series growth.
     *
     * <p>Two filters in a deliberate order. The deny-list runs first and is loud, because a forbidden tag
     * is a code defect that should be fixed rather than absorbed. The cap runs second as a backstop for
     * the identifier nobody thought to add to the list.
     */
    @Bean
    public MeterFilter cardinalityGuard() {
        return new MeterFilter() {

            private final java.util.Set<String> warned = java.util.concurrent.ConcurrentHashMap.newKeySet();
            private final java.util.Map<String, java.util.Set<String>> seen =
                    new java.util.concurrent.ConcurrentHashMap<>();

            @Override
            public Meter.Id map(Meter.Id id) {
                // Strips rather than rejects the whole meter. Losing one tag leaves a usable metric;
                // dropping the meter loses the signal entirely, and the signal is usually the more
                // valuable of the two.
                java.util.List<io.micrometer.core.instrument.Tag> kept = new java.util.ArrayList<>();
                boolean stripped = false;
                for (io.micrometer.core.instrument.Tag tag : id.getTagsAsIterable()) {
                    if (FORBIDDEN_METRIC_TAGS.contains(tag.getKey())) {
                        stripped = true;
                    } else {
                        kept.add(tag);
                    }
                }
                if (!stripped) {
                    return id;
                }
                if (warned.add(id.getName())) {
                    log.warn("Metric '{}' carried a high-cardinality tag, which has been stripped. "
                            + "A correlation or entity id belongs on a span, not on a metric — see "
                            + "ObservabilityConfiguration.", id.getName());
                }
                return id.replaceTags(kept);
            }

            @Override
            public MeterFilterReply accept(Meter.Id id) {
                java.util.Set<String> series =
                        seen.computeIfAbsent(id.getName(), name -> java.util.concurrent.ConcurrentHashMap.newKeySet());
                String signature = id.getTagsAsIterable().toString();
                if (series.contains(signature)) {
                    return MeterFilterReply.NEUTRAL;
                }
                if (series.size() >= MAX_SERIES_PER_METRIC) {
                    if (warned.add(id.getName() + ":capped")) {
                        log.error("Metric '{}' has reached {} distinct series and further series are being "
                                + "DENIED. This metric is almost certainly tagged with something unbounded.",
                                id.getName(), MAX_SERIES_PER_METRIC);
                    }
                    return MeterFilterReply.DENY;
                }
                series.add(signature);
                return MeterFilterReply.NEUTRAL;
            }
        };
    }

    /**
     * Percentile histograms for the metrics an SLO is written against, and for nothing else.
     *
     * <p>A histogram is not free — it multiplies a metric's series count by the number of buckets — so it
     * is enabled per metric rather than globally. {@code docs/operations/OBSERVABILITY.md} asks for p50,
     * p95 and p99 on request latency, which needs server-side buckets because a percentile computed from
     * per-instance pre-aggregated values cannot be averaged across instances and be correct.
     */
    @Bean
    public MeterFilter latencyHistograms() {
        return new MeterFilter() {
            @Override
            public io.micrometer.core.instrument.distribution.DistributionStatisticConfig configure(
                    Meter.Id id, io.micrometer.core.instrument.distribution.DistributionStatisticConfig config) {
                if (!id.getName().equals("http.server.requests")) {
                    return config;
                }
                return io.micrometer.core.instrument.distribution.DistributionStatisticConfig.builder()
                        .percentilesHistogram(true)
                        // Explicit boundaries rather than the defaults: these are the values the runbook
                        // alerts on, and a bucket edge that does not line up with an alert threshold makes
                        // the alert fire at a latency nobody chose.
                        .serviceLevelObjectives(
                                Duration.ofMillis(50).toNanos(),
                                Duration.ofMillis(100).toNanos(),
                                Duration.ofMillis(250).toNanos(),
                                Duration.ofMillis(500).toNanos(),
                                Duration.ofSeconds(1).toNanos(),
                                Duration.ofSeconds(2).toNanos(),
                                Duration.ofSeconds(5).toNanos())
                        .build()
                        .merge(config);
            }
        };
    }

    /**
     * Attaches the correlation id to spans. See {@link RequestIdSpanHandler}.
     *
     * <h2>This method must not take an {@code ObservationRegistry}</h2>
     * It used to, and the parameter was never read — but taking it prevented the application from
     * starting at all. {@code ObservationAutoConfiguration} builds {@code observationRegistry} by
     * collecting every {@link io.micrometer.observation.ObservationHandler} bean into it, and
     * {@link RequestIdSpanHandler} is one. So the registry depends on this bean; declaring a parameter of
     * that type made this bean depend on the registry, and Spring refuses the resulting cycle:
     *
     * <pre>
     *   observationRegistry → requestIdSpanHandler → observationRegistry
     * </pre>
     *
     * <p>The correct fix is to remove the unused parameter, which is what happened.
     * {@code spring.main.allow-circular-references=true} would also have started the application and
     * would have been the wrong answer twice over: it disables the check globally, hiding the next real
     * cycle, and it leaves the handler's initialisation order dependent on a half-built registry.
     *
     * <p>A handler is registered <em>by</em> the registry and never needs a reference <em>to</em> it. If
     * something here ever genuinely needs the registry, it must be injected lazily
     * ({@code ObjectProvider<ObservationRegistry>}) rather than as a constructor parameter.
     */
    @Bean
    public RequestIdSpanHandler requestIdSpanHandler() {
        log.info("Tracing: correlation id attached to spans as a high-cardinality key "
                + "(spans only, never a metric tag)");
        return new RequestIdSpanHandler();
    }
}
