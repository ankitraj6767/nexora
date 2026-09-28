package com.nexora.feed.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * Per-post impression counting: {@code nexora.feed.impressions.*}.
 *
 * <p>A module-level record rather than a field on {@code NexoraProperties.Feed}, like
 * {@code posts.domain.LinkPreviewProperties}: the platform record is shared substrate and this is feed's alone.
 *
 * @param enabled    whether {@link FeedImpressionWorker} runs at all. Off, markers are still recorded and the ranker
 *                   still reads them; counts simply stop advancing, and resume from the watermark when turned back
 *                   on as long as the markers are still inside their seven-day retention.
 *                   {@code NEXORA_FEED_IMPRESSIONS_ENABLED}
 * @param settleLag  how old a marker must be before it is counted. The watermark is a timestamp, and a transaction
 *                   that inserted markers but had not yet committed when a pass read past its {@code seen_at} would
 *                   be skipped for good. Marker inserts are single-statement transactions measured in milliseconds;
 *                   the lag is the margin. {@code NEXORA_FEED_IMPRESSIONS_SETTLE_LAG}
 * @param batchSize  markers per transaction (a batch is cut on a whole timestamp, so it can run slightly over)
 * @param maxPasses  batches per scheduled run, so a backlog drains over several runs rather than one long one
 */
@ConfigurationProperties(prefix = "nexora.feed.impressions")
public record FeedImpressionProperties(boolean enabled, Duration settleLag, int batchSize, int maxPasses) {

    public FeedImpressionProperties {
        settleLag = settleLag == null || settleLag.isNegative() ? Duration.ofSeconds(30) : settleLag;
        batchSize = batchSize <= 0 ? 2_000 : Math.min(batchSize, 20_000);
        maxPasses = maxPasses <= 0 ? 10 : Math.min(maxPasses, 100);
    }
}
