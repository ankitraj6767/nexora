package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.nexora.comments.api.CommentCreated;
import com.nexora.feed.infrastructure.ConversationOutcomeStore;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

/**
 * Reply outcomes against real SQL (V1055): the handler marks an impression, the worker folds closed windows into
 * counts, and the model reads them back. Runs only with {@code NEXORA_TEST_PG_URL}; see {@link ThrowawayPostgres}.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("conversation outcomes: impression → reply → aggregate (PostgreSQL)")
class FeedConversationOutcomeDbTest {

    private static final Instant SEEN = Instant.parse("2026-05-01T10:00:00Z");
    private static final ObjectMapper JSON = new ObjectMapper();

    private JdbcTemplate jdbc;
    private ConversationOutcomeStore store;
    private FeedConversationOutcomeHandler handler;
    private TransactionTemplate tx;
    private final SocialGraph graph = Mockito.mock(SocialGraph.class);
    /** Who each viewer is friends with; everybody else is followed. */
    private final Map<UUID, UUID> friendOf = new HashMap<>();

    @BeforeEach
    void clean() {
        jdbc = ThrowawayPostgres.jdbc();
        jdbc.execute("TRUNCATE feed_seen_marker, feed_timeline_entry, feed_conversation_outcome_daily");
        store = new ConversationOutcomeStore(jdbc);
        handler = new FeedConversationOutcomeHandler(store);
        tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        when(graph.relationships(any(), any())).thenAnswer(invocation -> {
            UUID viewer = invocation.getArgument(0);
            Collection<UUID> targets = invocation.getArgument(1);
            Map<UUID, Relationship> out = new HashMap<>();
            for (UUID target : targets) {
                boolean friends = target.equals(friendOf.get(viewer));
                out.put(target, new Relationship(viewer, target, false, false, true, friends, friends, false,
                        false, false, 0));
            }
            return out;
        });
    }

    private void impression(UUID viewer, UUID post, UUID author, String source, Instant seenAt) {
        jdbc.update("""
                INSERT INTO feed_timeline_entry (user_id, post_id, author_id, post_created_at, source)
                VALUES (?, ?, ?, ?, ?)
                """, viewer, post, author, Timestamp.from(seenAt.minus(Duration.ofHours(1))), source);
        jdbc.update("INSERT INTO feed_seen_marker (user_id, post_id, seen_at) VALUES (?, ?, ?)",
                viewer, post, Timestamp.from(seenAt));
    }

    private void comment(UUID commenter, UUID post, Instant at) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("commentId", UUID.randomUUID().toString());
        payload.put("postId", post.toString());
        payload.put("authorId", commenter.toString());
        payload.put("createdAt", at.toString());
        OutboxEvent event = Mockito.mock(OutboxEvent.class);
        when(event.getEventType()).thenReturn(CommentCreated.TYPE);
        tx.executeWithoutResult(status -> handler.handle(event, payload));
    }

    @SuppressWarnings("unchecked")
    private int resolve(Instant now) {
        FeedConversationOutcomeWorker worker = new FeedConversationOutcomeWorker(store, graph,
                ThrowawayPostgres.transactions(), Clock.fixed(now, ZoneOffset.UTC),
                Mockito.mock(ObjectProvider.class));
        Integer n = tx.execute(status -> worker.resolveBatch(now));
        return n == null ? 0 : n;
    }

    private Map<String, long[]> aggregate() {
        Map<String, long[]> out = new HashMap<>();
        jdbc.query("SELECT relationship, source, impressions, replies FROM feed_conversation_outcome_daily",
                rs -> {
                    out.put(rs.getString(1) + "|" + rs.getString(2), new long[]{rs.getLong(3), rs.getLong(4)});
                });
        return out;
    }

    @Test
    @DisplayName("a reply within 24h is counted once, a late one is not, and only counts outlive the marker")
    void endToEnd() {
        UUID alice = UUID.randomUUID();
        UUID bob = UUID.randomUUID();
        UUID carol = UUID.randomUUID();
        UUID friendAuthor = UUID.randomUUID();
        UUID followedAuthor = UUID.randomUUID();
        friendOf.put(alice, friendAuthor);
        friendOf.put(bob, friendAuthor);

        UUID friendPost = UUID.randomUUID();
        UUID followedPost = UUID.randomUUID();
        impression(alice, friendPost, friendAuthor, "FRIEND", SEEN);
        impression(bob, friendPost, friendAuthor, "FRIEND", SEEN);
        impression(alice, followedPost, followedAuthor, "FOLLOW", SEEN);
        impression(carol, followedPost, followedAuthor, "FOLLOW", SEEN);

        comment(alice, friendPost, SEEN.plus(Duration.ofHours(2)));
        comment(alice, friendPost, SEEN.plus(Duration.ofHours(3)));   // a second comment: still one outcome
        comment(carol, followedPost, SEEN.plus(Duration.ofHours(30))); // outside the window
        comment(bob, followedPost, SEEN.plus(Duration.ofHours(1)));    // bob was never shown it
        comment(alice, followedPost, SEEN.minus(Duration.ofMinutes(5))); // before the impression

        // Before the window (plus grace) closes nothing is resolved.
        assertThat(resolve(SEEN.plus(Duration.ofHours(24)))).isZero();

        assertThat(resolve(SEEN.plus(Duration.ofHours(26)))).isEqualTo(4);
        Map<String, long[]> counts = aggregate();
        assertThat(counts.get("FRIEND|FRIEND")).containsExactly(2, 1);
        assertThat(counts.get("FOLLOW|FOLLOW")).containsExactly(2, 0);

        // Resolved: a replayed event changes nothing, and a second pass counts nothing twice.
        comment(alice, friendPost, SEEN.plus(Duration.ofHours(2)));
        assertThat(resolve(SEEN.plus(Duration.ofHours(27)))).isZero();
        assertThat(aggregate().get("FRIEND|FRIEND")).containsExactly(2, 1);

        // Nothing in the aggregate identifies anybody.
        List<String> columns = jdbc.queryForList("""
                SELECT column_name FROM information_schema.columns
                 WHERE table_name = 'feed_conversation_outcome_daily'
                """, String.class);
        assertThat(columns).containsExactlyInAnyOrder("day", "relationship", "source", "impressions", "replies",
                "updated_at");
        assertThat(jdbc.queryForObject("SELECT min(day) FROM feed_conversation_outcome_daily", LocalDate.class))
                .isEqualTo(LocalDate.of(2026, 5, 1));
    }

    @Test
    @DisplayName("self-impressions and impressions without a timeline row are resolved but not counted")
    void notCounted() {
        UUID viewer = UUID.randomUUID();
        UUID ownPost = UUID.randomUUID();
        impression(viewer, ownPost, viewer, "FOLLOW", SEEN);
        UUID discoverPost = UUID.randomUUID();
        jdbc.update("INSERT INTO feed_seen_marker (user_id, post_id, seen_at) VALUES (?, ?, ?)",
                viewer, discoverPost, Timestamp.from(SEEN));

        assertThat(resolve(SEEN.plus(Duration.ofDays(2)))).isEqualTo(2);
        assertThat(aggregate()).isEmpty();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM feed_seen_marker WHERE outcome_resolved", Long.class))
                .isEqualTo(2);
    }

    @Test
    @DisplayName("the model reads the aggregate back and ranks the conversational bucket higher")
    void modelReadsBack() {
        LocalDate day = LocalDate.of(2026, 5, 1);
        store.addOutcomes(day, "FRIEND", "FRIEND", 3_000, 300);
        store.addOutcomes(day, "FOLLOW", "FOLLOW", 3_000, 60);
        store.addOutcomes(day.minusDays(60), "FOLLOW", "FOLLOW", 1_000_000, 900_000); // outside the window

        FeedConversationModel model = new FeedConversationModel(store,
                Clock.fixed(SEEN.plus(Duration.ofDays(1)), ZoneOffset.UTC));
        UUID viewer = UUID.randomUUID();
        UUID author = UUID.randomUUID();
        Relationship friend = new Relationship(viewer, author, false, false, true, true, true, false, false, false, 0);
        Relationship follow = new Relationship(viewer, author, false, false, true, false, false, false, false, false,
                0);
        double f = model.current().feature(friend, "FRIEND");
        double g = model.current().feature(follow, "FOLLOW");
        assertThat(f).isGreaterThan(g).isGreaterThan(0.9);
        assertThat(g).isGreaterThan(0).isLessThan(0.5);

        assertThat(store.pruneBefore(day.minusDays(30))).isEqualTo(1);
    }
}
