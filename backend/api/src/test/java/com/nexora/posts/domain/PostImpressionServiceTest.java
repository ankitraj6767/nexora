package com.nexora.posts.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.posts.api.PostImpressionSink;
import com.nexora.posts.infrastructure.PostImpressionStore;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The impression sink, against an in-memory store: what counts, what is dropped, and that a viewer is never
 * persisted in any form but a sketch register.
 */
class PostImpressionServiceTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();

    private final UUID author = Uuid7.generate();
    private final UUID post = Uuid7.generate();
    private final UUID otherPost = Uuid7.generate();

    private FakeStore store;
    private PostImpressionService service;

    @BeforeEach
    void setUp() {
        store = new FakeStore();
        store.authors.put(post, author);
        store.authors.put(otherPost, Uuid7.generate());
        service = new PostImpressionService(store, "test-key", Clock.fixed(NOW, ZoneOffset.UTC));
    }

    @Test
    @DisplayName("each distinct viewer is one impression and one unique viewer")
    void counts() {
        List<UUID> viewers = List.of(Uuid7.generate(), Uuid7.generate(), Uuid7.generate());

        PostImpressionSink.Applied applied = service.record(List.of(
                new PostImpressionSink.Impressions(post, viewers),
                new PostImpressionSink.Impressions(otherPost, viewers.subList(0, 1))));

        assertThat(applied.impressions()).isEqualTo(4);
        assertThat(applied.posts()).isEqualTo(2);
        assertThat(store.impressions.get(post)).isEqualTo(3);
        assertThat(store.uniques.get(post)).isEqualTo(3);
        assertThat(store.impressions.get(otherPost)).isEqualTo(1);
    }

    @Test
    @DisplayName("the per-author daily counter gets exactly the impressions the posts got, self-views excluded")
    void authorDaily() {
        UUID viewer = Uuid7.generate();
        UUID secondPost = Uuid7.generate();
        store.authors.put(secondPost, author);

        service.record(List.of(
                new PostImpressionSink.Impressions(post, List.of(author, viewer)),
                new PostImpressionSink.Impressions(secondPost, List.of(viewer, Uuid7.generate()))));

        // One from `post` (the author's own view dropped) plus two from `secondPost`, summed for the one author.
        assertThat(store.authorDaily).containsEntry(author, 3L);
    }

    @Test
    @DisplayName("the author's own view and unknown post ids are ignored, not errors")
    void ignored() {
        UUID viewer = Uuid7.generate();
        UUID unknown = Uuid7.generate();

        PostImpressionSink.Applied applied = service.record(List.of(
                new PostImpressionSink.Impressions(post, List.of(author, viewer)),
                new PostImpressionSink.Impressions(unknown, List.of(viewer))));

        assertThat(applied.impressions()).isEqualTo(1);
        assertThat(applied.ignored()).isEqualTo(2);
        assertThat(store.impressions).doesNotContainKey(unknown);
        assertThat(store.impressions.get(post)).isEqualTo(1);
    }

    @Test
    @DisplayName("a returning viewer in a later window adds an impression but not a unique viewer")
    void returningViewer() {
        UUID viewer = Uuid7.generate();
        service.record(List.of(new PostImpressionSink.Impressions(post, List.of(viewer))));
        // Seven days later the marker has expired and the viewer is shown the post again.
        service.record(List.of(new PostImpressionSink.Impressions(post, List.of(viewer))));

        assertThat(store.impressions.get(post)).isEqualTo(2);
        assertThat(store.uniques.get(post)).isEqualTo(1);
    }

    @Test
    @DisplayName("duplicate entries for one post in a batch are merged by viewer")
    void mergesWithinBatch() {
        UUID viewer = Uuid7.generate();
        service.record(List.of(
                new PostImpressionSink.Impressions(post, List.of(viewer)),
                new PostImpressionSink.Impressions(post, List.of(viewer))));

        assertThat(store.impressions.get(post)).isEqualTo(1);
    }

    @Test
    @DisplayName("nothing stored names a viewer: only fixed-size registers, and the hash is keyed")
    void noViewerPersisted() {
        UUID viewer = Uuid7.generate();
        service.record(List.of(new PostImpressionSink.Impressions(post, List.of(viewer))));

        assertThat(store.sketches.get(post)).hasSize(ViewerSketch.REGISTERS);
        PostImpressionService otherKey = new PostImpressionService(store, "another-key", Clock.systemUTC());
        assertThat(otherKey.viewerHash(viewer)).isNotEqualTo(service.viewerHash(viewer));
        assertThat(service.viewerHash(viewer)).isEqualTo(service.viewerHash(viewer));
    }

    @Test
    @DisplayName("an empty batch touches nothing")
    void empty() {
        assertThat(service.record(List.of())).isEqualTo(PostImpressionSink.Applied.NONE);
        assertThat(store.applyCalls).isZero();
    }

    /** posts_post counters and sketches in memory, with the store's SQL semantics (LEAST/GREATEST). */
    private static final class FakeStore extends PostImpressionStore {
        final Map<UUID, UUID> authors = new HashMap<>();
        final Map<UUID, Long> impressions = new HashMap<>();
        final Map<UUID, Long> uniques = new HashMap<>();
        final Map<UUID, byte[]> sketches = new HashMap<>();
        /** posts_impression_daily (V1071), keyed by author; the day is always NOW's in these tests. */
        final Map<UUID, Long> authorDaily = new HashMap<>();
        int applyCalls;

        @Override
        public void addAuthorDaily(Map<UUID, Long> impressionsByAuthor, Instant now) {
            impressionsByAuthor.forEach((id, add) -> authorDaily.merge(id, add, Long::sum));
        }

        FakeStore() {
            super(new org.springframework.jdbc.core.JdbcTemplate());
        }

        @Override
        public Map<UUID, UUID> authorsOf(Collection<UUID> postIds) {
            Map<UUID, UUID> found = new HashMap<>();
            postIds.forEach(id -> {
                if (authors.containsKey(id)) {
                    found.put(id, authors.get(id));
                }
            });
            return found;
        }

        @Override
        public Map<UUID, byte[]> lockSketches(Collection<UUID> postIds) {
            Map<UUID, byte[]> found = new HashMap<>();
            postIds.forEach(id -> {
                if (sketches.containsKey(id)) {
                    found.put(id, sketches.get(id));
                }
            });
            return found;
        }

        @Override
        public void apply(List<Update> updates, Instant now) {
            applyCalls++;
            for (Update update : new ArrayList<>(updates)) {
                long before = impressions.getOrDefault(update.postId(), 0L);
                impressions.put(update.postId(), before + update.addImpressions());
                long unique = Math.min(before + update.addImpressions(),
                        Math.max(uniques.getOrDefault(update.postId(), 0L), update.uniqueViewers()));
                uniques.put(update.postId(), unique);
                sketches.put(update.postId(), update.sketch());
            }
        }
    }
}
