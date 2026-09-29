package com.nexora.posts.infrastructure;

import com.nexora.posts.api.PostCandidates;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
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
import java.util.Set;
import java.util.UUID;

/**
 * The candidate reads behind {@code PostCandidates}' recommended-post methods.
 *
 * <h2>One predicate, stated once</h2>
 * {@link #ELIGIBLE} is the rule every read here shares: published, not deleted, not archived, {@code PUBLIC}, an
 * original rather than a repost. It is a constant rather than repeated in four query strings because the property
 * that matters — no non-public row can ever be a recommendation candidate — must not depend on four copies staying
 * identical.
 *
 * <h2>Indexes</h2>
 * By author: {@code posts_post_author_timeline_idx (author_id, created_at DESC)}. By hashtag:
 * {@code posts_entity_hashtag_idx (hashtag, post_id)} then the primary key. By community: the community feed index.
 * No new index is needed, which is why this ships without a migration.
 */
@Repository
public class RecommendedPostCandidateStore {

    /** The shared eligibility predicate, over alias {@code p}. */
    static final String ELIGIBLE = """
            p.deleted_at IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archived_at IS NULL
               AND p.audience = 'PUBLIC'
               AND p.kind <> 'REPOST'
               AND p.created_at < :before
               AND p.created_at >= :since
            """;

    private static final String COLUMNS = """
            p.id, p.author_id, p.created_at, p.reaction_count, p.comment_count, p.share_count, p.language
            """;

    private static final RowMapper<PostCandidates.Candidate> CANDIDATE = (rs, row) -> new PostCandidates.Candidate(
            rs.getObject("id", UUID.class),
            rs.getObject("author_id", UUID.class),
            rs.getTimestamp("created_at").toInstant(),
            Math.max(0, rs.getInt("reaction_count")),
            Math.max(0, rs.getInt("comment_count")),
            Math.max(0, rs.getInt("share_count")),
            rs.getString("language"));

    private final NamedParameterJdbcTemplate named;

    public RecommendedPostCandidateStore(JdbcTemplate jdbc) {
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    public List<PostCandidates.Candidate> byAuthors(Collection<UUID> authorIds, Instant before, Instant since,
                                                    int limit) {
        return named.query("""
                SELECT %s
                  FROM posts_post p
                 WHERE p.author_id IN (:ids)
                   AND p.community_id IS NULL AND p.event_id IS NULL AND p.author_page_id IS NULL
                   AND %s
                 ORDER BY p.created_at DESC, p.id DESC
                 LIMIT :max
                """.formatted(COLUMNS, ELIGIBLE), window(before, since, limit).addValue("ids", authorIds), CANDIDATE);
    }

    public List<PostCandidates.Candidate> withHashtags(Collection<String> tags, Instant before, Instant since,
                                                       int limit) {
        return named.query("""
                SELECT %s
                  FROM posts_post p
                 WHERE p.id IN (SELECT e.post_id FROM posts_entity e
                                 WHERE e.kind = 'HASHTAG' AND e.hashtag IN (:tags))
                   AND p.community_id IS NULL AND p.event_id IS NULL AND p.author_page_id IS NULL
                   AND %s
                 ORDER BY p.created_at DESC, p.id DESC
                 LIMIT :max
                """.formatted(COLUMNS, ELIGIBLE), window(before, since, limit).addValue("tags", tags), CANDIDATE);
    }

    public List<PostCandidates.Candidate> inCommunities(Collection<UUID> communityIds, Instant before,
                                                        Instant since, int limit) {
        return named.query("""
                SELECT %s
                  FROM posts_post p
                 WHERE p.community_id IN (:ids)
                   AND %s
                 ORDER BY p.created_at DESC, p.id DESC
                 LIMIT :max
                """.formatted(COLUMNS, ELIGIBLE), window(before, since, limit).addValue("ids", communityIds),
                CANDIDATE);
    }

    /** Hashtags of the public, live posts among {@code postIds}. Posts without a tag are absent. */
    public Map<UUID, Set<String>> publicHashtagsOf(Collection<UUID> postIds) {
        Map<UUID, Set<String>> byPost = new HashMap<>();
        named.query("""
                SELECT e.post_id, e.hashtag
                  FROM posts_entity e
                  JOIN posts_post p ON p.id = e.post_id
                 WHERE e.post_id IN (:ids) AND e.kind = 'HASHTAG' AND e.hashtag IS NOT NULL
                   AND p.deleted_at IS NULL AND p.state = 'PUBLISHED' AND p.archived_at IS NULL
                   AND p.audience = 'PUBLIC'
                """, new MapSqlParameterSource("ids", postIds), rs -> {
                    byPost.computeIfAbsent(rs.getObject("post_id", UUID.class), id -> new LinkedHashSet<>())
                            .add(rs.getString("hashtag"));
                });
        return byPost;
    }

    private static MapSqlParameterSource window(Instant before, Instant since, int limit) {
        return new MapSqlParameterSource()
                .addValue("before", Timestamp.from(before))
                .addValue("since", Timestamp.from(since))
                .addValue("max", limit);
    }
}
