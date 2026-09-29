package com.nexora.posts.infrastructure;

import com.nexora.platform.id.Uuid7;
import com.nexora.posts.api.DuplicateClusters;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;

import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The cluster query against real PostgreSQL: distinct authors, not posts, decide membership; the window and
 * scheduled posts are respected; and a 64-bit hash survives the round trip as text.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("posts: near-duplicate clusters (PostgreSQL)")
class DuplicateClusterStoreDbTest {

    private static final Instant NOW = Instant.parse("2026-09-28T12:00:00Z");
    /** Well above 2^53, so a JavaScript number would have corrupted it. */
    private static final long CAMPAIGN = 7_654_321_987_654_321_123L;
    private static final long INNOCENT = -1_234_567_890_123_456_789L;

    private JdbcTemplate jdbc;
    private DuplicateClusterStore store;
    private final List<UUID> inserted = new java.util.ArrayList<>();

    @BeforeEach
    void wire() {
        jdbc = ThrowawayPostgres.jdbc();
        store = new DuplicateClusterStore(jdbc);
        // Scoped to this test's hashes rather than a TRUNCATE, so it can share a database with other suites.
        jdbc.update("DELETE FROM posts_post WHERE simhash IN (?, ?)", CAMPAIGN, INNOCENT);
    }

    private UUID post(UUID author, long simhash, Instant at, String state) {
        UUID id = Uuid7.generate();
        jdbc.update("""
                INSERT INTO posts_post (id, author_id, kind, body, audience, state, simhash, created_at, updated_at,
                                        scheduled_for)
                VALUES (?, ?, 'TEXT', 'same words', 'PUBLIC', ?, ?, ?, ?, ?)
                """, id, author, state, simhash, Timestamp.from(at), Timestamp.from(at),
                "SCHEDULED".equals(state) ? Timestamp.from(at.plus(Duration.ofDays(1))) : null);
        inserted.add(id);
        return id;
    }

    @Test
    @DisplayName("a cluster needs distinct authors; one prolific account is not a campaign")
    void distinctAuthorsDecide() {
        Instant recent = NOW.minus(Duration.ofHours(2));
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID c = UUID.randomUUID();
        post(a, CAMPAIGN, recent, "PUBLISHED");
        post(b, CAMPAIGN, recent.plusSeconds(60), "PUBLISHED");
        post(c, CAMPAIGN, recent.plusSeconds(120), "PUBLISHED");
        post(c, CAMPAIGN, recent.plusSeconds(180), "PUBLISHED");
        // One account repeating itself five times.
        UUID solo = UUID.randomUUID();
        for (int i = 0; i < 5; i++) {
            post(solo, INNOCENT, recent.plusSeconds(i), "PUBLISHED");
        }

        List<DuplicateClusters.Cluster> clusters = store.clusters(NOW.minus(Duration.ofHours(24)), 3, 50).stream()
                .filter(c1 -> c1.simhash().equals(Long.toString(CAMPAIGN))
                        || c1.simhash().equals(Long.toString(INNOCENT)))
                .toList();

        assertThat(clusters).singleElement().satisfies(cluster -> {
            assertThat(cluster.simhash()).isEqualTo(Long.toString(CAMPAIGN));
            assertThat(cluster.distinctAuthors()).isEqualTo(3);
            assertThat(cluster.posts()).isEqualTo(4);
        });
    }

    @Test
    @DisplayName("posts outside the window, and scheduled posts nobody has seen, are not counted")
    void windowAndScheduled() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID c = UUID.randomUUID();
        post(a, CAMPAIGN, NOW.minus(Duration.ofHours(1)), "PUBLISHED");
        post(b, CAMPAIGN, NOW.minus(Duration.ofHours(1)), "SCHEDULED");
        post(c, CAMPAIGN, NOW.minus(Duration.ofDays(3)), "PUBLISHED");

        Instant since = NOW.minus(Duration.ofHours(24));
        assertThat(store.clusters(since, 2, 50))
                .noneMatch(cluster -> cluster.simhash().equals(Long.toString(CAMPAIGN)));
        assertThat(store.members(CAMPAIGN, since, 50)).extracting(DuplicateClusters.Member::authorId)
                .containsExactly(a);
    }

    @Test
    @DisplayName("members are newest first and report deletion without the body")
    void members() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID older = post(a, CAMPAIGN, NOW.minus(Duration.ofHours(3)), "PUBLISHED");
        UUID newer = post(b, CAMPAIGN, NOW.minus(Duration.ofHours(1)), "PUBLISHED");
        jdbc.update("UPDATE posts_post SET deleted_at = ? WHERE id = ?", Timestamp.from(NOW), older);

        List<DuplicateClusters.Member> members = store.members(CAMPAIGN, NOW.minus(Duration.ofHours(24)), 50);
        assertThat(members).extracting(DuplicateClusters.Member::postId).containsExactly(newer, older);
        assertThat(members.get(1).deleted()).isTrue();
        assertThat(members.get(0).deleted()).isFalse();
    }
}
