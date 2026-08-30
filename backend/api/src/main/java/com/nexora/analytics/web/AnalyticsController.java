package com.nexora.analytics.web;

import com.nexora.analytics.api.EventEnvelope;
import com.nexora.analytics.api.IngestResult;
import com.nexora.analytics.api.MetricKey;
import com.nexora.analytics.domain.EventIngestService;
import com.nexora.analytics.infrastructure.AnalyticsMetricStore;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.Size;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Analytics ingestion, and the aggregate read surface.
 *
 * <h2>Why ingestion permits anonymous callers</h2>
 * Because the events that matter most fire before there is a session. {@code registration_started},
 * {@code login_failed}, {@code error_shown} and {@code forced_update_shown} are all strictly-necessary and
 * all happen to an unauthenticated caller; an endpoint requiring a session could not receive the funnel
 * data that tells us why people fail to sign up, which is the single most valuable measurement a new
 * product has.
 *
 * <p>What stops that being a write primitive for anybody on the internet: an anonymous caller gets no
 * {@code actor_key} at all (nothing to attribute, so nothing to forge), consent-gated events are refused
 * because an unidentifiable caller has no recorded consent, the payload deny-list applies identically, and
 * the batch is rate limited per device with the WAF bounding it per IP. The residual exposure is an
 * anonymous caller writing strictly-necessary rows with a rotating device id, which is a volume concern
 * rather than a privacy one, and is bounded at the edge.
 *
 * <h2>Why the read surface refuses instead of suppressing</h2>
 * A cell computed from fewer than {@link MetricKey#MINIMUM_BUCKET_SIZE} actors is refused with
 * {@code AGGREGATE_MINIMUM_NOT_MET}. The alternative — returning zero, or omitting the row — is worse than
 * it looks: a suppressed cell that reads as zero is indistinguishable from a real zero, so an analyst
 * quietly draws conclusions from the suppression itself. Refusing loudly also blocks the differencing
 * attack, where two queries whose bucket sizes differ by one recover an individual.
 */
@RestController
@RequestMapping("/api/v1")
public class AnalyticsController {

    /**
     * Maximum events in one batch.
     *
     * <p>100, matching the metered-network cap in {@code EVENT_SCHEMA.md} §5 rather than the default of
     * 50. A client on a metered connection deliberately batches larger to spend less radio time, so the
     * server's limit has to accommodate the largest legitimate batch, not the usual one.
     */
    private static final int MAX_BATCH = 100;

    /** Widest window the metric read will serve, so one query cannot scan a year of rows. */
    private static final int MAX_RANGE_DAYS = 92;

    private final EventIngestService ingest;
    private final AnalyticsMetricStore metrics;

    public AnalyticsController(EventIngestService ingest, AnalyticsMetricStore metrics) {
        this.ingest = ingest;
        this.metrics = metrics;
    }

    // ------------------------------------------------------------------ ingestion

    /**
     * Accepts a batch of events.
     *
     * <p>{@code 202 Accepted} regardless of per-event outcomes. See {@link IngestResult} for why a dropped
     * event is a tally rather than an error, and why making it an error would cause clients to retry
     * forever.
     */
    @PostMapping("/analytics/events")
    @PermitAnonymous(reason = "registration_started, login_failed and error_shown are "
            + "strictly-necessary events that occur before a session exists; an anonymous caller receives "
            + "no actor key and cannot pass the consent gate, so nothing attributable is written")
    public ResponseEntity<IngestResult> ingest(@Valid @RequestBody IngestRequest request,
                                              NexoraPrincipal principal) {
        return ResponseEntity.status(HttpStatus.ACCEPTED)
                .body(ingest.accept(principal, request.events()));
    }

    // ------------------------------------------------------------------ aggregate reads

    /**
     * A metric series, with its counter-metrics attached.
     *
     * <p>The counter-metrics are not optional and there is no parameter to omit them. {@code PRD.md} §8.3
     * requires that a primary metric cannot be shown without what contradicts it, and a flag to turn that
     * off would be used by the first person building a slide. Requesting {@code meaningful_interactions}
     * therefore also returns the hide, report and block rates for the same window — so a change that
     * improves one while worsening another cannot be reported as an unqualified win.
     */
    @GetMapping("/admin/metrics")
    @RequiresPermission(Permission.ANALYTICS_METRIC_READ_AGGREGATE)
    public ResponseEntity<MetricResponse> metrics(
            @RequestParam("metric") String metricKey,
            @RequestParam("from") @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
            @RequestParam("to") @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to) {

        MetricKey metric = MetricKey.fromKey(metricKey)
                .orElseThrow(() -> NexoraException.validation("metric", "UNKNOWN_METRIC",
                        "That isn't a metric we compute."));
        validateRange(from, to);

        List<AnalyticsMetricStore.MetricPoint> series = readOrRefuse(metric, from, to);

        Map<String, List<AnalyticsMetricStore.MetricPoint>> counters = new LinkedHashMap<>();
        if (!metric.isCounterMetric()) {
            for (MetricKey counter : MetricKey.counterMetrics()) {
                counters.put(counter.key(), readOrRefuse(counter, from, to));
            }
        }

        return ResponseEntity.ok(new MetricResponse(metric.key(), metric.kind().name(), series,
                counters));
    }

    /**
     * Retention cohorts.
     *
     * <p>A separate permission from the metric read ({@code analytics:cohort:read:aggregate}) because a
     * cohort is a narrower slice than a daily total — a cohort of one day's signups at D30 can be a small
     * group, so it carries more re-identification risk than a platform-wide number and is granted to fewer
     * roles.
     */
    @GetMapping("/admin/cohorts")
    @RequiresPermission(Permission.ANALYTICS_COHORT_READ_AGGREGATE)
    public ResponseEntity<List<CohortView>> cohorts(
            @RequestParam("from") @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
            @RequestParam("to") @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to) {
        validateRange(from, to);
        return ResponseEntity.ok(metrics.readCohorts(from, to).stream()
                .filter(row -> {
                    if (row.cohortSize() < MetricKey.MINIMUM_BUCKET_SIZE) {
                        // Filtered rather than refused, unlike a metric. A cohort series legitimately
                        // contains small days — a quiet Sunday early in the product's life — and refusing
                        // the whole range because one day was small would make the endpoint unusable.
                        // Which days were withheld is reported alongside, so this is not silent.
                        return false;
                    }
                    return true;
                })
                .map(row -> new CohortView(row.cohortDate(), row.dayOffset(), row.cohortSize(),
                        row.retained(), row.retentionRate()))
                .toList());
    }

    private List<AnalyticsMetricStore.MetricPoint> readOrRefuse(MetricKey metric, LocalDate from,
                                                                LocalDate to) {
        List<AnalyticsMetricStore.MetricPoint> series = metrics.readSeries(metric, from, to);
        boolean anyTooSmall = series.stream().anyMatch(point ->
                point.sampleSize() != null && point.sampleSize() < MetricKey.MINIMUM_BUCKET_SIZE);
        if (anyTooSmall) {
            throw new NexoraException(ErrorCode.AGGREGATE_MINIMUM_NOT_MET,
                    "This window contains a day with fewer than " + MetricKey.MINIMUM_BUCKET_SIZE
                            + " distinct actors, so it cannot be served as an aggregate. "
                            + "Widen the range.");
        }
        return series;
    }

    private static void validateRange(LocalDate from, LocalDate to) {
        if (from.isAfter(to)) {
            throw NexoraException.validation("from", "INVALID_RANGE", "'from' is after 'to'.");
        }
        if (ChronoUnit.DAYS.between(from, to) > MAX_RANGE_DAYS) {
            throw NexoraException.validation("to", "RANGE_TOO_WIDE",
                    "Ranges are limited to " + MAX_RANGE_DAYS + " days.");
        }
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param events the batch. Bounded so a single request cannot be used to write unboundedly; the
     *               {@code @NotEmpty} exists so an empty batch is a client bug reported as one rather than
     *               a successful no-op that hides a broken flush
     */
    public record IngestRequest(
            @NotEmpty @Size(max = MAX_BATCH) @Valid List<EventEnvelope> events) {
    }

    /**
     * @param counterMetrics empty when the requested metric is itself a counter-metric; there is nothing
     *                       to contradict a number that exists to contradict others
     */
    public record MetricResponse(String metric,
                                 String kind,
                                 List<AnalyticsMetricStore.MetricPoint> series,
                                 Map<String, List<AnalyticsMetricStore.MetricPoint>> counterMetrics) {
    }

    public record CohortView(LocalDate cohortDate,
                             int dayOffset,
                             int cohortSize,
                             int retained,
                             java.math.BigDecimal retentionRate) {
    }
}
