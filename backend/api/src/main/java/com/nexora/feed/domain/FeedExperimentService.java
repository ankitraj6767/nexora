package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.FeedExperimentStore;
import com.nexora.featureflags.api.FlagAutomation;
import com.nexora.platform.error.NexoraException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;

/**
 * The staff read of the personalised-ranking experiment — {@code GET /api/v1/admin/feed/experiments}.
 *
 * <p>Everything it returns is an aggregate keyed by day and variant, plus the guardrail's own state. No user id and
 * no post id exist in either table, so there is nothing personal to filter.
 */
@Service
public class FeedExperimentService {

    /** Most days one page of the admin read returns. Two rows per day. */
    static final int MAX_DAYS = 90;

    private final FeedExperimentStore store;
    private final RankingVariantSelector selector;
    private final FlagAutomation flags;
    private final FeedPersonalisationProperties properties;
    private final Clock clock;

    public FeedExperimentService(FeedExperimentStore store, RankingVariantSelector selector, FlagAutomation flags,
                                 FeedPersonalisationProperties properties, Clock clock) {
        this.store = store;
        this.selector = selector;
        this.flags = flags;
        this.properties = properties;
        this.clock = clock;
    }

    /**
     * One page of daily aggregates, newest day first, with the guardrail state.
     *
     * @param before keyset cursor: days strictly before this one. Null for the first page (today included)
     * @param days   how many days, 1..{@value #MAX_DAYS}
     */
    @Transactional(readOnly = true)
    public Overview overview(LocalDate before, int days) {
        if (days < 1 || days > MAX_DAYS) {
            throw NexoraException.validation("days", "OUT_OF_RANGE", "days must be between 1 and %d."
                    .formatted(MAX_DAYS));
        }
        LocalDate today = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC);
        LocalDate upper = before == null || before.isAfter(today.plusDays(1)) ? today.plusDays(1) : before;
        LocalDate lower = upper.minusDays(days);
        List<DailyAggregate> rows = store.daily(lower, upper);
        // More pages exist only while the window has not run past the oldest recorded day.
        LocalDate next = store.hasDaysBefore(lower) ? lower : null;

        String flagKey = selector.flagKey();
        Optional<FlagAutomation.FlagState> flag = flags.state(flagKey);
        return new Overview(
                flagKey,
                properties.enabled(),
                flag.map(FlagAutomation.FlagState::enabled).orElse(false),
                flag.map(FlagAutomation.FlagState::rolloutPercent).orElse(0),
                new GuardrailConfig(properties.guardrail().enabled(), properties.guardrail().windowDays(),
                        properties.guardrail().minImpressions(), properties.guardrail().maxRelativeIncrease(),
                        properties.guardrail().minNegativeEvents()),
                store.guardrail(flagKey).orElse(null),
                rows,
                next);
    }

    /**
     * One day's counts for one variant.
     *
     * @param negative              hides plus not-interested
     * @param negativePerImpression the guardrail's rate for this day alone; null with no impressions, rather than a
     *                              misleading zero
     */
    public record DailyAggregate(LocalDate day, RankingVariant variant, long pagesServed, long itemsServed,
                                 long impressions, long hidePost, long hideAuthor, long notInterested,
                                 long negative, Double negativePerImpression) {

        public static DailyAggregate of(LocalDate day, RankingVariant variant, long pagesServed, long itemsServed,
                                        long impressions, long hidePost, long hideAuthor, long notInterested) {
            long negative = hidePost + hideAuthor + notInterested;
            return new DailyAggregate(day, variant, pagesServed, itemsServed, impressions, hidePost, hideAuthor,
                    notInterested, negative, impressions == 0 ? null : (double) negative / impressions);
        }
    }

    /** The guardrail's persisted state for one flag. */
    public record GuardrailState(String flagKey, String state, LocalDate armedFrom, Instant lastEvaluatedAt,
                                 String lastOutcome, long controlImpressions, long controlNegative,
                                 long treatmentImpressions, long treatmentNegative, Double controlRate,
                                 Double treatmentRate, Instant trippedAt, String detail) {
    }

    public record GuardrailConfig(boolean enabled, int windowDays, long minImpressions, double maxRelativeIncrease,
                                  long minNegativeEvents) {
    }

    /**
     * @param experimentEnabled {@code nexora.feed.personalisation.enabled}
     * @param flagEnabled       the flag's master switch now
     * @param guardrail         null until the guardrail has evaluated once
     * @param nextCursor        pass as {@code before} for older days; null when there are none
     */
    public record Overview(String flagKey, boolean experimentEnabled, boolean flagEnabled, int rolloutPercent,
                           GuardrailConfig guardrailConfig, GuardrailState guardrail, List<DailyAggregate> days,
                           LocalDate nextCursor) {
    }
}
