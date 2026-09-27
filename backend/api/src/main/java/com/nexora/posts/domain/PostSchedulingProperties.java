package com.nexora.posts.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * Scheduled posts: {@code nexora.posts.scheduling.*}.
 *
 * <p>A module-level record rather than a field on {@code NexoraProperties}, like {@code VideoProperties}: nothing
 * outside {@code posts} reads these, and widening the platform record would make every module recompile for a
 * setting only one of them has.
 *
 * @param enabled       whether this process runs {@link ScheduledPostPublisher}. Every process may leave it on —
 *                      the claim is {@code FOR UPDATE SKIP LOCKED}, so two publishers split the work instead of
 *                      doubling it — and a deployment that runs the job only in {@code nexora-workers} turns it off
 *                      in the API
 * @param minLead       the earliest a post may be scheduled, from now. Five minutes: anything sooner is "post now"
 *                      with extra steps, and a lead shorter than one publisher interval would publish late by
 *                      construction
 * @param maxLead       the furthest ahead a post may be scheduled
 * @param maxPerAccount how many scheduled posts one account may hold at once — a scheduler is the most useful tool
 *                      for coordinated posting, so the queue is bounded like every other per-account resource
 * @param batchSize     how many due posts one publisher pass claims
 * @param restrictionRetry how long a due post waits when its author is currently restricted from posting, before
 *                      the publisher looks at it again
 */
@ConfigurationProperties(prefix = "nexora.posts.scheduling")
public record PostSchedulingProperties(boolean enabled, Duration minLead, Duration maxLead, int maxPerAccount,
                                       int batchSize, Duration restrictionRetry) {

    public PostSchedulingProperties {
        minLead = minLead == null || minLead.isNegative() ? Duration.ofMinutes(5) : minLead;
        maxLead = maxLead == null || maxLead.compareTo(minLead) <= 0 ? Duration.ofDays(90) : maxLead;
        maxPerAccount = maxPerAccount <= 0 ? 100 : maxPerAccount;
        batchSize = batchSize <= 0 ? 50 : Math.min(batchSize, 500);
        restrictionRetry = restrictionRetry == null || restrictionRetry.isNegative() || restrictionRetry.isZero()
                ? Duration.ofMinutes(15)
                : restrictionRetry;
    }
}
