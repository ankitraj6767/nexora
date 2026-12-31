package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.RankedHomeSnapshotRow;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Immutable bounded HOME membership and its ranked-window traversal.
 *
 * <p>Positions address an ordered scalar snapshot, so neither overlapping stream nor a replay of a
 * page creates another copy of a candidate. The source query supplies the exact database tie order.
 * The ranker still decides membership within the legacy merged three-times-limit candidate window;
 * the unserved ranked remainder is drained before a new window is opened.
 */
final class RankedHomePlan {

    static final int MAX_SNAPSHOT = 800;
    static final int MAX_PULL_AUTHORS = 200;
    private static final int OVERFETCH = 3;

    private RankedHomePlan() {}

    record Snapshot(List<UUID> ids, List<Integer> pullPositions, boolean retainedLimit) {
        Snapshot {
            ids = List.copyOf(ids);
            pullPositions = List.copyOf(pullPositions);
            if (ids.size() > MAX_SNAPSHOT || new HashSet<>(ids).size() != ids.size()
                    || new HashSet<>(pullPositions).size() != pullPositions.size()) {
                throw new IllegalArgumentException("Invalid ranked HOME snapshot.");
            }
            int previous = -1;
            for (int position : pullPositions) {
                if (position <= previous || position >= ids.size()) {
                    throw new IllegalArgumentException("Invalid ranked HOME source order.");
                }
                previous = position;
            }
        }

        List<UUID> idsAt(List<Integer> positions) {
            return positions.stream().map(ids::get).toList();
        }
    }

    record Progress(int primaryOffset, int pullOffset, List<Integer> considered,
                    List<Integer> pending, int rankingVersion, RankingVariant variant) {
        Progress {
            considered = List.copyOf(considered);
            pending = List.copyOf(pending);
        }

        static Progress start() {
            return new Progress(0, 0, List.of(), List.of(), 0, null);
        }
    }

    record Window(Progress progress, List<Integer> candidates) {
        Window {
            candidates = List.copyOf(candidates);
        }
    }

    /**
     * The input is already in database time/id order; do not change that order in Java.
     * The caller reads one extra row to distinguish a bounded snapshot from actual exhaustion.
     */
    static Snapshot snapshot(List<RankedHomeSnapshotRow> rows, Set<UUID> pullAuthors, int cap) {
        if (cap < 1 || cap > MAX_SNAPSHOT || pullAuthors.size() > MAX_PULL_AUTHORS
                || rows.size() > cap + 1) {
            throw new IllegalArgumentException("Invalid ranked HOME snapshot bounds.");
        }
        List<UUID> ids = new ArrayList<>(Math.min(cap, rows.size()));
        List<Integer> pull = new ArrayList<>();
        for (int i = 0; i < Math.min(cap, rows.size()); i++) {
            RankedHomeSnapshotRow row = rows.get(i);
            ids.add(row.postId());
            if (pullAuthors.contains(row.authorId())) {
                pull.add(i);
            }
        }
        return new Snapshot(ids, pull, rows.size() > cap);
    }

    static boolean hasMore(Snapshot snapshot, Progress progress) {
        return !progress.pending().isEmpty() || progress.considered().size() < snapshot.ids().size();
    }

    /** Open one new window. Duplicate-only windows advance in memory without reranking or more queries. */
    static Window nextWindow(Snapshot snapshot, Progress before, int limit) {
        if (limit < 1 || limit > 100 || !before.pending().isEmpty()) {
            throw new IllegalArgumentException("Invalid ranked HOME window request.");
        }
        int primary = before.primaryOffset();
        int pull = before.pullOffset();
        int width = OVERFETCH * limit;
        Set<Integer> seen = new HashSet<>(before.considered());
        LinkedHashSet<Integer> candidates = new LinkedHashSet<>();
        while (candidates.isEmpty() && seen.size() < snapshot.ids().size()
                && (primary < snapshot.ids().size() || pull < snapshot.pullPositions().size())) {
            int primaryEnd = Math.min(snapshot.ids().size(), primary + width);
            for (int i = primary; i < primaryEnd; i++) {
                candidates.add(i);
            }
            primary = primaryEnd;
            int pullEnd = Math.min(snapshot.pullPositions().size(), pull + width);
            candidates.addAll(snapshot.pullPositions().subList(pull, pullEnd));
            pull = pullEnd;
            candidates.removeAll(seen);
        }
        List<Integer> considered = new ArrayList<>(before.considered());
        considered.addAll(candidates);
        Progress advanced = new Progress(primary, pull, considered, List.of(), 0, null);
        return new Window(advanced, List.copyOf(candidates));
    }

    /** The current ranker may omit candidates removed by normal current filters. */
    static Progress ranked(Window window, List<Integer> order, int version, RankingVariant variant) {
        if (version < 0 || new HashSet<>(order).size() != order.size()
                || !new HashSet<>(window.candidates()).containsAll(order)) {
            throw new IllegalArgumentException("Invalid ranked HOME order.");
        }
        Progress p = window.progress();
        return new Progress(p.primaryOffset(), p.pullOffset(), p.considered(), order, version, variant);
    }

    /** Retire the examined prefix only; the unserved suffix remains in this same ranked window. */
    static Progress consume(Progress progress, int count) {
        if (count < 0 || count > progress.pending().size()) {
            throw new IllegalArgumentException("Invalid ranked HOME consumption.");
        }
        return new Progress(progress.primaryOffset(), progress.pullOffset(), progress.considered(),
                progress.pending().subList(count, progress.pending().size()),
                progress.rankingVersion(), progress.variant());
    }
}
