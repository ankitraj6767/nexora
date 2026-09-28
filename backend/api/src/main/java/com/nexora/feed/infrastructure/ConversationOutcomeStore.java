package com.nexora.feed.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.UUID;

/**
 * Reply outcomes for the ranker's {@code conversationProbability} term (V1055).
 *
 * <p>Two halves: the per-impression flags on {@code feed_seen_marker} (which expire with the marker after seven
 * days) and the aggregate {@code feed_conversation_outcome_daily} (counts only, no ids). Plain JDBC rather than the
 * JPA repository because {@code SeenMarkerEntity} deliberately does not map the outcome columns — nothing on the read
 * path may see them — and every statement here is a set-based update.
 *
 * <p>Callers run these inside their own transaction; nothing here opens one.
 */
@Repository
public class ConversationOutcomeStore {

    /** How long after first being shown a post a comment still counts as the impression's outcome. */
    public static final java.time.Duration OUTCOME_WINDOW = java.time.Duration.ofHours(24);

    private final JdbcTemplate jdbc;

    public ConversationOutcomeStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Marks the viewer's impression of a post as followed by a conversation.
     *
     * <p>Only an impression shown at most {@link #OUTCOME_WINDOW} before the comment and not yet folded into the
     * aggregate. Idempotent: a redelivered event, or a second comment on the same post, sets the same flag.
     *
     * @return 1 when an impression was marked, 0 when there was none in the window (the common case: most
     *         comments are not on a post the commenter was shown in a feed)
     */
    public int markConversed(UUID viewerId, UUID postId, Instant commentedAt) {
        return jdbc.update("""
                        UPDATE feed_seen_marker
                           SET conversed = true
                         WHERE user_id = ?
                           AND post_id = ?
                           AND NOT conversed
                           AND NOT outcome_resolved
                           AND seen_at <= ?
                           AND seen_at >= ?
                        """,
                viewerId, postId, Timestamp.from(commentedAt), Timestamp.from(commentedAt.minus(OUTCOME_WINDOW)));
    }

    /**
     * Claims unresolved impressions whose outcome window has closed, oldest first, locking them.
     *
     * <p>{@code FOR UPDATE OF m SKIP LOCKED}, so two instances resolve disjoint batches and a concurrent
     * {@link #markConversed} on a claimed row waits for the resolving transaction and then matches nothing
     * ({@code NOT outcome_resolved}) — an outcome is counted once or not at all, never twice.
     *
     * <p>Joined to the viewer's timeline row for the author and source. An impression with no timeline row (a
     * discover or communities post, or one whose row has since been pruned or purged) comes back with a null author
     * and is resolved without being counted: the ranker scores timeline candidates, so those are the buckets it
     * needs.
     */
    public List<Unresolved> claimUnresolved(Instant closedBefore, int limit) {
        return jdbc.query("""
                        SELECT m.user_id, m.post_id, m.seen_at, m.conversed, t.author_id, t.source
                          FROM feed_seen_marker m
                          LEFT JOIN feed_timeline_entry t
                                 ON t.user_id = m.user_id AND t.post_id = m.post_id
                         WHERE NOT m.outcome_resolved
                           AND m.seen_at < ?
                         ORDER BY m.seen_at
                         LIMIT ?
                           FOR UPDATE OF m SKIP LOCKED
                        """,
                (rs, i) -> new Unresolved(
                        rs.getObject("user_id", UUID.class),
                        rs.getObject("post_id", UUID.class),
                        rs.getTimestamp("seen_at").toInstant(),
                        rs.getBoolean("conversed"),
                        rs.getObject("author_id", UUID.class),
                        rs.getString("source")),
                Timestamp.from(closedBefore), limit);
    }

    /** Marks claimed impressions resolved. One statement for the batch. */
    public int markResolved(UUID viewerId, Collection<UUID> postIds) {
        if (postIds.isEmpty()) {
            return 0;
        }
        return jdbc.update("""
                        UPDATE feed_seen_marker
                           SET outcome_resolved = true
                         WHERE user_id = ?
                           AND post_id = ANY (?)
                        """,
                viewerId, postIds.toArray(UUID[]::new));
    }

    /** Adds one bucket's counts for a day. */
    public void addOutcomes(LocalDate day, String relationship, String source, long impressions, long replies) {
        jdbc.update("""
                        INSERT INTO feed_conversation_outcome_daily
                            (day, relationship, source, impressions, replies, updated_at)
                        VALUES (?, ?, ?, ?, ?, now())
                        ON CONFLICT (day, relationship, source) DO UPDATE
                           SET impressions = feed_conversation_outcome_daily.impressions + excluded.impressions,
                               replies     = feed_conversation_outcome_daily.replies + excluded.replies,
                               updated_at  = now()
                        """,
                java.sql.Date.valueOf(day), relationship, source, impressions, replies);
    }

    /** Totals per bucket over impression days on or after {@code since}. */
    public List<BucketTotal> totalsSince(LocalDate since) {
        return jdbc.query("""
                        SELECT relationship, source, sum(impressions) AS impressions, sum(replies) AS replies
                          FROM feed_conversation_outcome_daily
                         WHERE day >= ?
                         GROUP BY relationship, source
                        """,
                (rs, i) -> new BucketTotal(rs.getString("relationship"), rs.getString("source"),
                        rs.getLong("impressions"), rs.getLong("replies")),
                java.sql.Date.valueOf(since));
    }

    /** Deletes aggregate days before {@code before}. */
    public int pruneBefore(LocalDate before) {
        return jdbc.update("DELETE FROM feed_conversation_outcome_daily WHERE day < ?", java.sql.Date.valueOf(before));
    }

    /**
     * An impression whose outcome window has closed.
     *
     * @param authorId null when the viewer has no timeline row for the post
     * @param source   the timeline row's source, null with the author
     */
    public record Unresolved(UUID viewerId, UUID postId, Instant seenAt, boolean conversed, UUID authorId,
                             String source) {
    }

    /** Summed counts for one (relationship, source) bucket. */
    public record BucketTotal(String relationship, String source, long impressions, long replies) {
    }
}
