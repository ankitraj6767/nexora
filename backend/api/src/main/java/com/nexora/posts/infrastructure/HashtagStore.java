package com.nexora.posts.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * {@code posts_hashtag} and {@code posts_hashtag_follow}.
 *
 * <p>JDBC rather than JPA for the same reason {@code HiddenMessageStore} is: every operation here is an upsert,
 * a set membership test or a batch lookup, none of which wants an entity with a lifecycle — and the upserts need
 * {@code ON CONFLICT}, which JPA cannot express.
 */
@Repository
public class HashtagStore {

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate named;

    public HashtagStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    // ------------------------------------------------------------------ the registry

    /**
     * Records that a post just published with its hashtags.
     *
     * <p>{@code posts_hashtag} had no writer at all, which is why it was empty on every database: the trending
     * query joins it to read {@code blocked}, so trending produced nothing, and a hashtag follow — whose foreign
     * key points at it — could never be written. Called once per publication (create, approval, a scheduled post
     * going live), from the post's own stored spans, so the counts are of published posts.
     *
     * @return how many tags were registered or bumped
     */
    public int registerUsage(UUID postId, Instant now) {
        return jdbc.update("""
                INSERT INTO posts_hashtag (tag, post_count, first_used_at, last_used_at)
                SELECT DISTINCT e.hashtag, 1, ?::timestamptz, ?::timestamptz
                  FROM posts_entity e
                 WHERE e.post_id = ?::uuid AND e.kind = 'HASHTAG' AND e.hashtag IS NOT NULL
                ON CONFLICT (tag) DO UPDATE
                   SET post_count = posts_hashtag.post_count + 1,
                       last_used_at = GREATEST(posts_hashtag.last_used_at, EXCLUDED.last_used_at)
                """, now.atOffset(java.time.ZoneOffset.UTC), now.atOffset(java.time.ZoneOffset.UTC), postId);
    }

    /** Whether T&amp;S has blocked this tag. An unknown tag is not blocked. */
    public boolean isBlocked(String tag) {
        List<Boolean> rows = jdbc.queryForList(
                "SELECT blocked FROM posts_hashtag WHERE tag = ?", Boolean.class, tag);
        return !rows.isEmpty() && Boolean.TRUE.equals(rows.getFirst());
    }

    /** How many published posts carry the tag, or empty for a tag never registered. */
    public Optional<Long> postCount(String tag) {
        List<Long> rows = jdbc.queryForList(
                "SELECT post_count FROM posts_hashtag WHERE tag = ?", Long.class, tag);
        return rows.isEmpty() ? Optional.empty() : Optional.ofNullable(rows.getFirst());
    }

    // ------------------------------------------------------------------ follows

    /** Serialize ordinary same-owner follow additions before their shared cardinality check. */
    public void lockFollowOwner(UUID userId) {
        jdbc.queryForObject("""
                SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(
                    concat('nexora:posts:hashtag-follow:v1:', CAST(? AS text)), 0))
                """, Integer.class, userId);
    }

    /**
     * Follows a tag. Idempotent.
     *
     * <p>Registers the tag first when nobody has used it yet, because the follow's foreign key needs the row and
     * following a tag before its first post — an upcoming event's tag — is a reasonable thing to do. The
     * registered row carries a zero count, so it is inert everywhere counts are read.
     *
     * @return true when this call created the follow
     */
    public boolean follow(UUID userId, String tag, Instant now) {
        jdbc.update("""
                INSERT INTO posts_hashtag (tag, post_count, first_used_at, last_used_at)
                VALUES (?, 0, ?::timestamptz, ?::timestamptz)
                ON CONFLICT (tag) DO NOTHING
                """, tag, now.atOffset(java.time.ZoneOffset.UTC), now.atOffset(java.time.ZoneOffset.UTC));
        return jdbc.update("""
                INSERT INTO posts_hashtag_follow (user_id, tag, created_at)
                VALUES (?::uuid, ?, ?::timestamptz)
                ON CONFLICT (user_id, tag) DO NOTHING
                """, userId, tag, now.atOffset(java.time.ZoneOffset.UTC)) > 0;
    }

    /** @return true when a follow was removed. Idempotent. */
    public boolean unfollow(UUID userId, String tag) {
        return jdbc.update("DELETE FROM posts_hashtag_follow WHERE user_id = ? AND tag = ?", userId, tag) > 0;
    }

    public long countFollows(UUID userId) {
        Long count = jdbc.queryForObject(
                "SELECT count(*) FROM posts_hashtag_follow WHERE user_id = ?", Long.class, userId);
        return count == null ? 0 : count;
    }

    /**
     * The tags an account follows, newest follow first, bounded.
     *
     * <p>Blocked tags are excluded: a tag T&amp;S blocked after somebody followed it must stop shaping their
     * feed at once, not when they notice and unfollow.
     */
    public Set<String> followedTags(UUID userId, int limit) {
        return new LinkedHashSet<>(jdbc.queryForList("""
                SELECT f.tag FROM posts_hashtag_follow f
                  JOIN posts_hashtag h ON h.tag = f.tag
                 WHERE f.user_id = ? AND NOT h.blocked
                 ORDER BY f.created_at DESC, f.tag
                 LIMIT ?
                """, String.class, userId, limit));
    }

    /** Which of these tags the account follows. One query. */
    public Set<String> followedAmong(UUID userId, Collection<String> tags) {
        if (tags == null || tags.isEmpty()) {
            return Set.of();
        }
        return new LinkedHashSet<>(named.queryForList("""
                SELECT tag FROM posts_hashtag_follow WHERE user_id = :userId AND tag IN (:tags)
                """, new MapSqlParameterSource().addValue("userId", userId).addValue("tags", tags),
                String.class));
    }

    /** One followed tag and when. */
    public record Follow(String tag, Instant followedAt) {
    }

    /**
     * A keyset page of an account's follows, newest first, ties broken by tag.
     *
     * @param afterFollowedAt with {@code afterTag}, the last row of the previous page; both null for the first
     */
    public List<Follow> followsPage(UUID userId, Instant afterFollowedAt, String afterTag, int limit) {
        MapSqlParameterSource params = new MapSqlParameterSource()
                .addValue("userId", userId)
                .addValue("limit", limit);
        String keyset = "";
        if (afterFollowedAt != null) {
            keyset = " AND (created_at < :at OR (created_at = :at AND tag > :tag))";
            params.addValue("at", afterFollowedAt.atOffset(java.time.ZoneOffset.UTC)).addValue("tag", afterTag);
        }
        return named.query("""
                SELECT tag, created_at FROM posts_hashtag_follow
                 WHERE user_id = :userId""" + keyset + """
                 ORDER BY created_at DESC, tag ASC
                 LIMIT :limit
                """, params, (rs, row) -> new Follow(rs.getString("tag"),
                rs.getTimestamp("created_at").toInstant()));
    }

    // ------------------------------------------------------------------ spans

    /**
     * The hashtags on each of a set of posts, in one query.
     *
     * <p>For the feed ranker's interest term, which needs the tags of sixty candidates at once; per post this would
     * be the N+1 {@code QueryCountAssertion} exists to fail. Served by {@code posts_entity_post_idx}.
     */
    public Map<UUID, Set<String>> hashtagsOf(Collection<UUID> postIds) {
        if (postIds == null || postIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, Set<String>> byPost = new HashMap<>();
        named.query("""
                SELECT post_id, hashtag FROM posts_entity
                 WHERE post_id IN (:ids) AND kind = 'HASHTAG' AND hashtag IS NOT NULL
                """, new MapSqlParameterSource("ids", postIds), rs -> {
                    byPost.computeIfAbsent(rs.getObject("post_id", UUID.class), id -> new LinkedHashSet<>())
                            .add(rs.getString("hashtag"));
                });
        return byPost;
    }
}
