package com.nexora.posts.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * Link previews: {@code nexora.posts.link-previews.*}.
 *
 * <p>A module-level record for the reason {@link PostSchedulingProperties} gives.
 *
 * @param enabled      whether posts' first links are queued and fetched at all. Off, nothing is written and nothing
 *                     leaves the network; previews already stored still render. {@code NEXORA_LINK_PREVIEWS_ENABLED}
 * @param timeout      the budget for each host contacted — {@code SafeHttpClient} applies it to the connect and to
 *                     the whole exchange of every hop, and each redirect hop is re-validated as a new host. Short on
 *                     purpose: a preview is decoration, and a slow site must cost a worker seconds, not minutes
 * @param batchSize    rows one worker pass claims
 * @param maxAttempts  fetch attempts before a row settles as {@code FAILED}
 * @param retryAfter   how long a transient failure waits before the next attempt
 * @param refreshAfter written as {@code expires_at}: when a settled {@code OK} card is refetched. The worker claims
 *                     expired rows only after pending ones, so a backlog of new links always goes first
 * @param refreshBatchSize   most expired cards one pass refetches, and only with whatever room the pending claim left
 *                           in {@code batchSize}. {@code NEXORA_LINK_PREVIEW_REFRESH_BATCH}
 * @param maxRefreshFailures consecutive failed refreshes before an {@code OK} card is retired as {@code FAILED}. Until
 *                           then the old card keeps rendering and the row is retried after {@code retryAfter}.
 *                           {@code NEXORA_LINK_PREVIEW_MAX_REFRESH_FAILURES}
 */
@ConfigurationProperties(prefix = "nexora.posts.link-previews")
public record LinkPreviewProperties(boolean enabled, Duration timeout, int batchSize, int maxAttempts,
                                    Duration retryAfter, Duration refreshAfter,
                                    int refreshBatchSize, int maxRefreshFailures) {

    /** The shape before refresh existed: refresh defaults apply. */
    public LinkPreviewProperties(boolean enabled, Duration timeout, int batchSize, int maxAttempts,
                                 Duration retryAfter, Duration refreshAfter) {
        this(enabled, timeout, batchSize, maxAttempts, retryAfter, refreshAfter, 0, 0);
    }

    @org.springframework.boot.context.properties.bind.ConstructorBinding
    public LinkPreviewProperties {
        refreshBatchSize = refreshBatchSize <= 0 ? 5 : Math.min(refreshBatchSize, 50);
        maxRefreshFailures = maxRefreshFailures <= 0 ? 3 : Math.min(maxRefreshFailures, 20);
        timeout = timeout == null || timeout.isNegative() || timeout.isZero()
                ? Duration.ofSeconds(3)
                // Capped: this runs on a scheduler thread, and a misconfigured minute-long timeout times three
                // redirect hops times a batch would stall every other preview behind it.
                : (timeout.compareTo(Duration.ofSeconds(10)) > 0 ? Duration.ofSeconds(10) : timeout);
        batchSize = batchSize <= 0 ? 10 : Math.min(batchSize, 50);
        maxAttempts = maxAttempts <= 0 ? 3 : Math.min(maxAttempts, 10);
        retryAfter = retryAfter == null || retryAfter.isNegative() || retryAfter.isZero()
                ? Duration.ofMinutes(5)
                : retryAfter;
        refreshAfter = refreshAfter == null || refreshAfter.isNegative() || refreshAfter.isZero()
                ? Duration.ofDays(7)
                : refreshAfter;
    }
}
