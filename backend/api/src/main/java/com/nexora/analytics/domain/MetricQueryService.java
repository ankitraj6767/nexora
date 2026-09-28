package com.nexora.analytics.domain;

import com.nexora.analytics.api.CohortRow;
import com.nexora.analytics.api.MetricKey;
import com.nexora.analytics.api.MetricPoint;
import com.nexora.analytics.infrastructure.AnalyticsMetricStore;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.List;

/**
 * Reads of the pre-aggregated metric tables, with the small-bucket rule applied.
 *
 * <h2>Why this exists</h2>
 * {@code AnalyticsController} injected {@code AnalyticsMetricStore} and called it directly, which broke
 * {@code LayerArchTest.webDoesNotReachInfrastructure}. The rule's justification applies unusually well here:
 * "a controller that reaches infrastructure directly has skipped the layer that decides what it may return" —
 * and in analytics, what may be returned is a <b>privacy</b> decision, not a formatting one.
 *
 * <p>The store exposes eleven public methods including {@code writeMetric}, {@code writeCohort},
 * {@code distinctActors} and {@code countByProperty}. A controller holding it could reach all of them. The two
 * reads a staff dashboard legitimately needs are the two on this class.
 *
 * <h2>The minimum bucket rule lives here</h2>
 * An aggregate computed over very few actors is not an aggregate; it is a description of those actors. So a
 * series containing any bucket below {@link MetricKey#MINIMUM_BUCKET_SIZE} is refused outright rather than
 * being returned with the small buckets dropped.
 *
 * <p>Refused rather than filtered, deliberately. Silently omitting a day would leave a gap a reader would
 * interpret as "no activity", which is both wrong and unfalsifiable from the response. And filtering does not
 * even achieve the privacy goal: a reader who knows the total and sees every bucket but one can recover the
 * missing bucket by subtraction, which is the standard complementary-release attack on suppressed cells.
 */
@Service
public class MetricQueryService implements com.nexora.analytics.api.DailyMetrics {

    private final AnalyticsMetricStore store;

    public MetricQueryService(AnalyticsMetricStore store) {
        this.store = store;
    }

    /**
     * A metric series over an inclusive date range.
     *
     * @throws NexoraException {@code AGGREGATE_MINIMUM_NOT_MET} when any bucket in the range is computed over
     *                         fewer than {@link MetricKey#MINIMUM_BUCKET_SIZE} actors
     */
    @Override
    @Transactional(readOnly = true)
    public List<MetricPoint> series(MetricKey metric, LocalDate from, LocalDate to) {
        List<MetricPoint> series = store.readSeries(metric, from, to);

        boolean anyTooSmall = series.stream().anyMatch(point ->
                point.sampleSize() != null && point.sampleSize() < MetricKey.MINIMUM_BUCKET_SIZE);
        if (anyTooSmall) {
            // Names the threshold and the remedy but never which day, nor the small figure itself. The
            // threshold is a public constant, so stating it discloses nothing; naming the day would disclose
            // that it had between one and k-1 actors, which is most of what the rule is withholding.
            throw new NexoraException(ErrorCode.AGGREGATE_MINIMUM_NOT_MET,
                    "This window contains a day with fewer than " + MetricKey.MINIMUM_BUCKET_SIZE
                            + " distinct actors, so it cannot be served as an aggregate. "
                            + "Widen the range.");
        }
        return series;
    }

    /**
     * Stored cohort rows in an inclusive range.
     *
     * <p>Not subject to the bucket rule, and the asymmetry is deliberate rather than an oversight: a cohort
     * row carries {@code cohortSize} explicitly, so a reader can see for themselves that a cohort of three is
     * not worth reasoning about. A metric point's sample size is metadata about a value that looks
     * authoritative on its own, which is why that one has to be enforced.
     */
    @Override
    @Transactional(readOnly = true)
    public List<CohortRow> cohorts(LocalDate from, LocalDate to) {
        return store.readCohorts(from, to);
    }
}
