package com.nexora.posts.infrastructure;

import com.nexora.posts.api.DuplicateClusters;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;

/**
 * {@link DuplicateClusters} over {@code posts_post.simhash}.
 *
 * <p>The window predicate is on {@code created_at}, served by {@code posts_post_recent_idx}; grouping then happens
 * over that window only, so the cost is bounded by recent volume rather than by the table. Scheduled posts that
 * have not published are excluded (nobody has seen them), and so are page posts' bylines — the author id is the
 * operator, which is what a coordination signal is about.
 */
@Repository
public class DuplicateClusterStore implements DuplicateClusters {

    private final JdbcTemplate jdbc;

    public DuplicateClusterStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Cluster> clusters(Instant since, int minAuthors, int limit) {
        return jdbc.query("""
                        SELECT simhash,
                               count(DISTINCT author_id) AS authors,
                               count(*)                  AS posts,
                               min(created_at)           AS first_seen,
                               max(created_at)           AS last_seen
                          FROM posts_post
                         WHERE simhash IS NOT NULL
                           AND created_at >= ?
                           AND state <> 'SCHEDULED'
                         GROUP BY simhash
                        HAVING count(DISTINCT author_id) >= ?
                         ORDER BY count(DISTINCT author_id) DESC, max(created_at) DESC
                         LIMIT ?
                        """,
                (rs, i) -> new Cluster(Long.toString(rs.getLong("simhash")), rs.getInt("authors"),
                        rs.getInt("posts"), rs.getTimestamp("first_seen").toInstant(),
                        rs.getTimestamp("last_seen").toInstant()),
                Timestamp.from(since), minAuthors, limit);
    }

    @Override
    @Transactional(readOnly = true)
    public List<Member> members(long simhash, Instant since, int limit) {
        return jdbc.query("""
                        SELECT id, author_id, state, deleted_at IS NOT NULL AS deleted, created_at
                          FROM posts_post
                         WHERE simhash = ? AND created_at >= ? AND state <> 'SCHEDULED'
                         ORDER BY created_at DESC, id DESC
                         LIMIT ?
                        """,
                (rs, i) -> new Member(rs.getObject("id", java.util.UUID.class),
                        rs.getObject("author_id", java.util.UUID.class), rs.getString("state"),
                        rs.getBoolean("deleted"), rs.getTimestamp("created_at").toInstant()),
                simhash, Timestamp.from(since), limit);
    }
}
