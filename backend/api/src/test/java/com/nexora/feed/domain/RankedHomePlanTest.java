package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.RankedHomeSnapshotRow;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

class RankedHomePlanTest {

    private static final UUID GENERAL = new UUID(0, 1);
    private static final UUID PULL = new UUID(0, 2);

    @Test void originalOlderThenNewerRankOrderDrainsAllWithoutDuplicate() {
        assertDrains(rows(3, i -> i != 1, i -> 3 - i), 2, Map.of(id(0), 20, id(1), 10, id(2), 30));
    }

    @Test void originalNewerThenOldestRankOrderDoesNotLoseMiddle() {
        assertDrains(rows(3, i -> i != 0, i -> 3 - i), 2, Map.of(id(0), 30, id(1), 10, id(2), 20));
    }

    @Test void equalTimestampGroupPreservesDatabaseOrderAcrossWindows() {
        assertDrains(rows(101, i -> i % 2 == 0, i -> 1), 5, Map.of());
    }

    @Test void completeNoAndOlderPullOverlapAllDrain() {
        assertDrains(rows(101, i -> true, i -> i / 3), 7, Map.of());
        assertDrains(rows(101, i -> false, i -> i / 3), 7, Map.of());
        assertDrains(rows(155, i -> i >= 50, i -> 200 - i), 5, Map.of());
    }

    @Test void snapshotBoundExplicitlyDistinguishesRetainedLimit() {
        var rows = rows(801, i -> i % 3 == 0, i -> 1000 - i);
        var snap = RankedHomePlan.snapshot(rows, Set.of(PULL), 800);
        assertThat(snap.retainedLimit()).isTrue();
        assertThat(snap.ids()).hasSize(800);
        assertThat(drain(snap, 20, Map.of())).hasSize(800).doesNotHaveDuplicates();
        assertThat(RankedHomePlan.snapshot(rows.subList(0, 800), Set.of(PULL), 800).retainedLimit()).isFalse();
    }

    @Test void seededMatrixKeepsFirstPageMembershipAndDrainsEveryRetainedRow() {
        Random random = new Random(20261231L);
        for (int count : List.of(0, 1, 3, 21, 80, 121, 400, 800)) {
            for (int limit : List.of(1, 2, 5, 20, 100)) {
                List<RankedHomeSnapshotRow> rows = rows(count, i -> random.nextBoolean(),
                        i -> random.nextInt(Math.max(1, count / 5)));
                Map<UUID, Integer> scores = new java.util.HashMap<>();
                rows.forEach(row -> scores.put(row.postId(), random.nextInt(20)));
                assertDrains(rows, limit, scores);
            }
        }
    }

    @Test void currentFilteredCandidateCanBeRetiredWithoutDiscardingPendingSuffix() {
        var snap = RankedHomePlan.snapshot(rows(10, i -> false, i -> 10 - i), Set.of(PULL), 800);
        var w = RankedHomePlan.nextWindow(snap, RankedHomePlan.Progress.start(), 2);
        var ranked = RankedHomePlan.ranked(w, List.of(2, 4, 5), 1, RankingVariant.CONTROL);
        var after = RankedHomePlan.consume(ranked, 2);
        assertThat(after.pending()).containsExactly(5);
        assertThat(RankedHomePlan.hasMore(snap, after)).isTrue();
        var next = RankedHomePlan.nextWindow(snap, RankedHomePlan.consume(after, 1), 2);
        assertThat(next.candidates()).containsExactly(6, 7, 8, 9);
    }

    private static void assertDrains(List<RankedHomeSnapshotRow> rows, int limit, Map<UUID, Integer> scores) {
        var snap = RankedHomePlan.snapshot(rows, Set.of(PULL), 800);
        assertThat(snap.retainedLimit()).isFalse();
        var drained = drain(snap, limit, scores);
        assertThat(drained).containsExactlyInAnyOrderElementsOf(snap.ids()).doesNotHaveDuplicates();
        if (!rows.isEmpty()) {
            var w = RankedHomePlan.nextWindow(snap, RankedHomePlan.Progress.start(), limit);
            LinkedHashSet<Integer> expected = new LinkedHashSet<>();
            for (int i = 0; i < Math.min(rows.size(), 3 * limit); i++) expected.add(i);
            expected.addAll(snap.pullPositions().stream().limit(3L * limit).toList());
            assertThat(w.candidates()).containsExactlyElementsOf(expected);
            assertThat(drained.subList(0, Math.min(limit, rows.size())))
                    .containsExactlyElementsOf(snap.idsAt(rank(snap, List.copyOf(expected), scores)).stream()
                            .limit(limit).toList());
        }
    }

    private static List<UUID> drain(RankedHomePlan.Snapshot snapshot, int limit, Map<UUID, Integer> scores) {
        var p = RankedHomePlan.Progress.start();
        List<UUID> result = new ArrayList<>();
        for (int i = 0; i <= snapshot.ids().size() && RankedHomePlan.hasMore(snapshot, p); i++) {
            if (p.pending().isEmpty()) {
                var w = RankedHomePlan.nextWindow(snapshot, p, limit);
                assertThat(RankedHomePlan.nextWindow(snapshot, p, limit)).isEqualTo(w);
                p = RankedHomePlan.ranked(w, rank(snapshot, w.candidates(), scores), 1, RankingVariant.CONTROL);
            }
            int count = Math.min(limit, p.pending().size());
            assertThat(count).isPositive();
            result.addAll(snapshot.idsAt(p.pending().subList(0, count)));
            var next = RankedHomePlan.consume(p, count);
            assertThat(RankedHomePlan.consume(p, count)).isEqualTo(next);
            p = next;
        }
        assertThat(RankedHomePlan.hasMore(snapshot, p)).isFalse();
        assertThat(new HashSet<>(result)).hasSize(result.size());
        return result;
    }

    // Score order, then stable source insertion order in this pure planner test. Actual ranker remains unchanged.
    private static List<Integer> rank(RankedHomePlan.Snapshot snapshot, List<Integer> indexes,
                                      Map<UUID, Integer> scores) {
        return indexes.stream().sorted(Comparator.comparingInt((Integer i) ->
                scores.getOrDefault(snapshot.ids().get(i), 0)).reversed()).toList();
    }

    private static UUID id(int i) { return new UUID(0, i + 100L); }

    private static List<RankedHomeSnapshotRow> rows(int count, java.util.function.IntPredicate pull,
                                                    java.util.function.IntUnaryOperator time) {
        List<RankedHomeSnapshotRow> rows = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            rows.add(new RankedHomeSnapshotRow(id(i), pull.test(i) ? PULL : GENERAL,
                    Instant.ofEpochSecond(time.applyAsInt(i))));
        }
        // Emulate database order for the synthetic planner; real PostgreSQL order tested separately.
        rows.sort(Comparator.comparing(RankedHomeSnapshotRow::createdAt)
                .thenComparing(row -> row.postId().toString()).reversed());
        return rows;
    }
}
