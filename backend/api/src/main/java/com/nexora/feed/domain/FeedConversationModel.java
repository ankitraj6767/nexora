package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.ConversationOutcomeStore;
import com.nexora.socialgraph.api.Relationship;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * The {@code conversationProbability} feature: how likely an impression in a candidate's bucket is to be followed by
 * the viewer commenting or replying within 24 hours, smoothed and normalised to 0..1.
 *
 * <h2>What it is estimated from</h2>
 * {@code feed_conversation_outcome_daily} (V1055): per impression day, per relationship bucket (close friend, friend,
 * mutual, follow, friend-of-friend, none, muted) and per feed source, how many impressions were shown and how many
 * were followed by a comment. Written by {@link FeedConversationOutcomeWorker} from {@code feed_seen_marker} and
 * {@code comments.CommentCreated}. Counts only — the feature is a property of a <em>kind</em> of impression, never of
 * a viewer, an author or a post, which is the privacy line the data was collected under.
 *
 * <h2>Smoothing</h2>
 * Empirical Bayes, two levels, so a thin bucket is pulled toward its relationship and a thin relationship toward the
 * global rate:
 * <pre>
 *   p_global      = R / I
 *   p_rel         = (R_rel + M * p_global) / (I_rel + M)
 *   p_rel,source  = (R_bucket + M * p_rel) / (I_bucket + M)          M = {@value #PRIOR_IMPRESSIONS}
 * </pre>
 * The feature is {@code p_bucket / max(p over observed buckets)}, so the most conversational kind of impression
 * scores 1 and the term is bounded by its configured weight like every other term in {@link FeedRanker}. A ratio
 * rather than the raw probability because reply rates are a few percent: multiplied directly by a weight of 0.6 the
 * term would move scores by hundredths and be indistinguishable from zero.
 *
 * <h2>Zero on missing data</h2>
 * Zero — not a prior — when the table holds fewer than {@value #MINIMUM_IMPRESSIONS} impressions in the window, when
 * the candidate's relationship bucket has never been observed, when the read failed, or when no reply has ever been
 * recorded. An unobserved bucket falls back to its relationship-level estimate when that exists; it never falls back
 * to the global rate, because a global rate attached to a bucket nobody has measured would be a made-up number.
 *
 * <h2>Cost on the read path</h2>
 * None per candidate. The whole table (at most a few dozen buckets) is read once per {@link #REFRESH} into an
 * immutable {@link Snapshot}; ranking a page does map lookups. A failed refresh keeps the previous snapshot.
 */
@Component
public class FeedConversationModel {

    private static final Logger log = LoggerFactory.getLogger(FeedConversationModel.class);

    /** Pseudo-impressions of prior per smoothing level. */
    static final double PRIOR_IMPRESSIONS = 200;

    /** Below this many impressions in the window the model is not trusted at all, and every feature is 0. */
    static final long MINIMUM_IMPRESSIONS = 1_000;

    /** How many impression days the estimate uses. */
    static final int WINDOW_DAYS = 28;

    /** How long one snapshot serves. */
    static final Duration REFRESH = Duration.ofMinutes(10);

    private final ConversationOutcomeStore store;
    private final Clock clock;

    private volatile Snapshot snapshot = Snapshot.EMPTY;
    private volatile Instant loadedAt = Instant.EPOCH;

    public FeedConversationModel(ConversationOutcomeStore store, Clock clock) {
        this.store = store;
        this.clock = clock;
    }

    /** The current snapshot, refreshed at most once per {@link #REFRESH}. Never null, never throws. */
    public Snapshot current() {
        Instant now = clock.instant();
        if (Duration.between(loadedAt, now).compareTo(REFRESH) >= 0) {
            synchronized (this) {
                if (Duration.between(loadedAt, now).compareTo(REFRESH) >= 0) {
                    try {
                        LocalDate since = LocalDate.ofInstant(now, ZoneOffset.UTC).minusDays(WINDOW_DAYS);
                        snapshot = Snapshot.from(store.totalsSince(since));
                    } catch (RuntimeException e) {
                        // Keep what we had; an empty snapshot on first failure. The term degrades to zero, never
                        // to an error on the feed.
                        log.warn("Conversation outcome model refresh failed; keeping the previous snapshot: {}",
                                e.toString());
                    }
                    loadedAt = now;
                }
            }
        }
        return snapshot;
    }

    /** The relationship bucket an impression is counted under. Shared by the recorder and the ranker. */
    public static String relationshipBucket(Relationship relationship) {
        if (relationship == null) {
            return "NONE";
        }
        if (relationship.self()) {
            return "SELF";
        }
        if (relationship.viewerMutedTarget()) {
            return "MUTED";
        }
        if (relationship.targetListsViewerAsCloseFriend()) {
            return "CLOSE_FRIEND";
        }
        if (relationship.friends()) {
            return "FRIEND";
        }
        if (relationship.mutualFollow()) {
            return "MUTUAL";
        }
        if (relationship.viewerFollowsTarget()) {
            return "FOLLOW";
        }
        if (relationship.friendOfFriend()) {
            return "FOF";
        }
        return "NONE";
    }

    /**
     * The smoothed, normalised estimates for one window. Immutable.
     *
     * @param features 0..1 per {@code relationship|source}
     * @param byRelationship 0..1 per relationship, the fallback for an unobserved source
     */
    public record Snapshot(Map<String, Double> features, Map<String, Double> byRelationship, long impressions) {

        public static final Snapshot EMPTY = new Snapshot(Map.of(), Map.of(), 0);

        /** Builds the snapshot from bucket totals. Pure, so the smoothing is testable as a function. */
        public static Snapshot from(List<ConversationOutcomeStore.BucketTotal> totals) {
            long impressions = 0;
            long replies = 0;
            Map<String, long[]> relationships = new HashMap<>();
            for (ConversationOutcomeStore.BucketTotal total : totals) {
                if (total.impressions() <= 0 || "SELF".equals(total.relationship())) {
                    continue;
                }
                long r = Math.min(Math.max(0, total.replies()), total.impressions());
                impressions += total.impressions();
                replies += r;
                long[] rel = relationships.computeIfAbsent(total.relationship(), key -> new long[2]);
                rel[0] += total.impressions();
                rel[1] += r;
            }
            if (impressions < MINIMUM_IMPRESSIONS || replies == 0) {
                return new Snapshot(Map.of(), Map.of(), impressions);
            }
            double global = (double) replies / impressions;

            Map<String, Double> relRates = new HashMap<>();
            relationships.forEach((rel, counts) ->
                    relRates.put(rel, (counts[1] + PRIOR_IMPRESSIONS * global) / (counts[0] + PRIOR_IMPRESSIONS)));

            Map<String, Double> bucketRates = new HashMap<>();
            for (ConversationOutcomeStore.BucketTotal total : totals) {
                Double prior = relRates.get(total.relationship());
                if (prior == null || total.impressions() <= 0) {
                    continue;
                }
                long r = Math.min(Math.max(0, total.replies()), total.impressions());
                bucketRates.put(key(total.relationship(), total.source()),
                        (r + PRIOR_IMPRESSIONS * prior) / (total.impressions() + PRIOR_IMPRESSIONS));
            }

            double max = 0;
            for (double rate : bucketRates.values()) {
                max = Math.max(max, rate);
            }
            for (double rate : relRates.values()) {
                max = Math.max(max, rate);
            }
            if (max <= 0) {
                return new Snapshot(Map.of(), Map.of(), impressions);
            }
            Map<String, Double> features = new HashMap<>();
            double ceiling = max;
            bucketRates.forEach((bucket, rate) -> features.put(bucket, Math.min(1.0, rate / ceiling)));
            Map<String, Double> byRelationship = new HashMap<>();
            relRates.forEach((rel, rate) -> byRelationship.put(rel, Math.min(1.0, rate / ceiling)));
            return new Snapshot(Map.copyOf(features), Map.copyOf(byRelationship), impressions);
        }

        /**
         * The feature for a candidate: its bucket's estimate, else its relationship's, else 0. Self is always 0 —
         * an author's own post is not an invitation to a conversation with themselves.
         */
        public double feature(Relationship relationship, String source) {
            String rel = relationshipBucket(relationship);
            if ("SELF".equals(rel)) {
                return 0;
            }
            Double exact = features.get(key(rel, source == null ? "" : source));
            if (exact != null) {
                return exact;
            }
            return byRelationship.getOrDefault(rel, 0.0);
        }

        public boolean ready() {
            return !byRelationship.isEmpty();
        }

        private static String key(String relationship, String source) {
            return relationship + "|" + source;
        }
    }
}
