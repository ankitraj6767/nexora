package com.nexora.feed.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.posts.api.PostImpressionSink;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/**
 * Impression aggregation is exactly-once: the watermark and the increments commit together, so a crash, a restart
 * or a second instance never counts a marker twice, and a re-reported impression is never counted at all.
 *
 * <p>The "database" here is an in-memory model with real transaction semantics — {@link FakeDb} snapshots at begin
 * and restores on rollback — so the property under test is the worker's, not the fakes'.
 */
class FeedImpressionWorkerTest {

    private static final Instant T0 = PropertiesFixture.fixedNow();
    private static final Duration LAG = Duration.ofSeconds(30);

    private FakeDb db;
    private MutableClock clock;

    @BeforeEach
    void setUp() {
        db = new FakeDb();
        clock = new MutableClock(T0.plus(Duration.ofHours(1)));
    }

    private FeedImpressionWorker worker(int batchSize) {
        @SuppressWarnings("unchecked")
        ObjectProvider<io.micrometer.core.instrument.MeterRegistry> meters = mock(ObjectProvider.class);
        return new FeedImpressionWorker(db.ledger, db.sink, new FeedImpressionProperties(true, LAG, batchSize, 10),
                db.transactions, clock, meters);
    }

    @Test
    @DisplayName("every marker is counted once, however many passes run")
    void countsOnce() {
        UUID post = Uuid7.generate();
        for (int i = 0; i < 25; i++) {
            db.recordMarker(Uuid7.generate(), post, T0.plusSeconds(i));
        }

        FeedImpressionWorker worker = worker(10);
        worker.countImpressions();
        worker.countImpressions();
        worker.countImpressions();

        assertThat(db.impressions.get(post)).isEqualTo(25);
    }

    @Test
    @DisplayName("a re-reported impression inserts no marker, so it is never counted again")
    void reReportIsNotCounted() {
        UUID viewer = Uuid7.generate();
        UUID post = Uuid7.generate();
        db.recordMarker(viewer, post, T0);
        worker(10).countImpressions();

        // The client retries the same report later: ON CONFLICT DO NOTHING keeps the original marker.
        db.recordMarker(viewer, post, T0.plusSeconds(600));
        clock.advance(Duration.ofMinutes(20));
        worker(10).countImpressions();

        assertThat(db.impressions.get(post)).isEqualTo(1);
    }

    @Test
    @DisplayName("a crash after the increments but before commit rolls both back; the retry counts once")
    void crashMidPassIsIdempotent() {
        UUID post = Uuid7.generate();
        for (int i = 0; i < 5; i++) {
            db.recordMarker(Uuid7.generate(), post, T0.plusSeconds(i));
        }
        db.failAdvanceOnce = true;

        worker(100).countImpressions();
        assertThat(db.impressions.getOrDefault(post, 0L)).isZero();
        assertThat(db.cursor).isEqualTo(Instant.EPOCH);

        // Restart.
        worker(100).countImpressions();
        worker(100).countImpressions();
        assertThat(db.impressions.get(post)).isEqualTo(5);
    }

    @Test
    @DisplayName("a sink failure leaves the watermark where it was")
    void sinkFailure() {
        UUID post = Uuid7.generate();
        db.recordMarker(Uuid7.generate(), post, T0);
        db.failSinkOnce = true;

        worker(100).countImpressions();
        assertThat(db.cursor).isEqualTo(Instant.EPOCH);

        worker(100).countImpressions();
        assertThat(db.impressions.get(post)).isEqualTo(1);
        assertThat(db.cursor).isEqualTo(T0);
    }

    @Test
    @DisplayName("markers younger than the settle lag wait for the next pass")
    void settleLag() {
        UUID post = Uuid7.generate();
        Instant now = clock.instant();
        db.recordMarker(Uuid7.generate(), post, now.minusSeconds(60));
        db.recordMarker(Uuid7.generate(), post, now.minusSeconds(5));

        worker(100).countImpressions();
        assertThat(db.impressions.get(post)).isEqualTo(1);

        clock.advance(Duration.ofMinutes(1));
        worker(100).countImpressions();
        assertThat(db.impressions.get(post)).isEqualTo(2);
    }

    @Test
    @DisplayName("a batch never splits a timestamp: markers sharing seen_at are counted in the same pass")
    void tiesAreWhole() {
        UUID post = Uuid7.generate();
        // One impression report inserts all its markers with the same seen_at.
        for (int i = 0; i < 7; i++) {
            db.recordMarker(Uuid7.generate(), post, T0);
        }
        db.recordMarker(Uuid7.generate(), post, T0.plusSeconds(1));

        FeedImpressionWorker worker = worker(3);
        assertThat(worker.runPass()).isEqualTo(7);
        assertThat(db.cursor).isEqualTo(T0);
        assertThat(worker.runPass()).isEqualTo(1);
        assertThat(worker.runPass()).isEqualTo(-1);
    }

    @Test
    @DisplayName("while another instance holds the cursor, a pass does nothing")
    void cursorHeldElsewhere() {
        UUID post = Uuid7.generate();
        db.recordMarker(Uuid7.generate(), post, T0);
        db.cursorLocked = true;

        assertThat(worker(100).runPass()).isEqualTo(-1);
        assertThat(db.impressions).isEmpty();
    }

    @Test
    @DisplayName("aggregation groups by post with distinct viewers")
    void aggregate() {
        UUID a = Uuid7.generate();
        UUID b = Uuid7.generate();
        UUID viewer = Uuid7.generate();
        List<PostImpressionSink.Impressions> batch = FeedImpressionWorker.aggregate(List.of(
                new FeedImpressionWorker.Marker(viewer, a),
                new FeedImpressionWorker.Marker(viewer, a),
                new FeedImpressionWorker.Marker(Uuid7.generate(), a),
                new FeedImpressionWorker.Marker(viewer, b)));

        assertThat(batch).hasSize(2);
        assertThat(batch.get(0).postId()).isEqualTo(a);
        assertThat(batch.get(0).viewerIds()).hasSize(2);
        assertThat(batch.get(1).viewerIds()).containsExactly(viewer);
    }

    // ------------------------------------------------------------------ fakes

    /** feed_seen_marker, the cursor row and posts' counters, with snapshot/restore transactions. */
    private static final class FakeDb {
        /** (viewer, post) → seen_at, the marker table's primary key. */
        Map<String, Instant> markers = new LinkedHashMap<>();
        Map<String, UUID[]> markerKeys = new HashMap<>();
        Instant cursor = Instant.EPOCH;
        Map<UUID, Long> impressions = new HashMap<>();
        boolean cursorLocked;
        boolean failAdvanceOnce;
        boolean failSinkOnce;

        private Instant snapshotCursor;
        private Map<UUID, Long> snapshotImpressions;

        void recordMarker(UUID viewer, UUID post, Instant seenAt) {
            String key = viewer + "|" + post;
            if (!markers.containsKey(key)) {
                markers.put(key, seenAt);
                markerKeys.put(key, new UUID[]{viewer, post});
            }
        }

        final PlatformTransactionManager transactions = new PlatformTransactionManager() {
            @Override
            public TransactionStatus getTransaction(TransactionDefinition definition) {
                snapshotCursor = cursor;
                snapshotImpressions = new HashMap<>(impressions);
                return new SimpleTransactionStatus(true);
            }

            @Override
            public void commit(TransactionStatus status) {
                snapshotCursor = null;
                snapshotImpressions = null;
            }

            @Override
            public void rollback(TransactionStatus status) {
                cursor = snapshotCursor;
                impressions = snapshotImpressions;
            }
        };

        final FeedImpressionWorker.Ledger ledger = new FeedImpressionWorker.Ledger() {
            @Override
            public Optional<Instant> lockCursor(String name) {
                return cursorLocked ? Optional.empty() : Optional.of(cursor);
            }

            @Override
            public Optional<Instant> windowEnd(Instant after, Instant upper, int batchSize) {
                List<Instant> ordered = new ArrayList<>();
                markers.values().stream().filter(t -> t.isAfter(after) && t.isBefore(upper)).sorted()
                        .forEach(ordered::add);
                if (ordered.isEmpty()) {
                    return Optional.empty();
                }
                return Optional.of(ordered.size() >= batchSize ? ordered.get(batchSize - 1) : ordered.getLast());
            }

            @Override
            public List<FeedImpressionWorker.Marker> markersIn(Instant after, Instant through) {
                List<FeedImpressionWorker.Marker> found = new ArrayList<>();
                markers.forEach((key, seenAt) -> {
                    if (seenAt.isAfter(after) && !seenAt.isAfter(through)) {
                        UUID[] ids = markerKeys.get(key);
                        found.add(new FeedImpressionWorker.Marker(ids[0], ids[1]));
                    }
                });
                return found;
            }

            @Override
            public void advance(String name, Instant to) {
                cursor = to;
                if (failAdvanceOnce) {
                    failAdvanceOnce = false;
                    throw new IllegalStateException("connection reset before commit");
                }
            }
        };

        final PostImpressionSink sink = new PostImpressionSink() {
            @Override
            public Applied record(Collection<Impressions> batch) {
                long total = 0;
                for (Impressions entry : batch) {
                    impressions.merge(entry.postId(), (long) entry.viewerIds().size(), Long::sum);
                    total += entry.viewerIds().size();
                }
                if (failSinkOnce) {
                    failSinkOnce = false;
                    throw new IllegalStateException("sink failed after writing");
                }
                return new Applied(batch.size(), total, 0);
            }
        };
    }

    private static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration by) {
            now = now.plus(by);
        }

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
