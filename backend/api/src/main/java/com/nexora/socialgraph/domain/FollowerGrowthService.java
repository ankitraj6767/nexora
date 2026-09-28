package com.nexora.socialgraph.domain;

import com.nexora.socialgraph.api.FollowerGrowth;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.FollowerDailyStore;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * {@link FollowerGrowth}: gains from the follow rows themselves, losses from the V1048 counter, and a running total
 * reconstructed backwards from today's live follower count.
 *
 * <h2>Why gained is two numbers added</h2>
 * A surviving edge still has its {@code created_at}; an edge that was later removed does not exist any more. The
 * counter's {@code gained_removed} is written on the removed edge's <em>creation</em> day when it goes, so surviving +
 * removed is every follow that began that day — and the nets telescope into the real change in the count, which is what
 * makes the backwards total exact for everything the counter has seen.
 *
 * <h2>What it cannot see, stated rather than smoothed</h2>
 * Removals by account erasure are not counted (the erasing saga deletes rows, it does not unfollow), and removals from
 * before V1048 were never recorded. Both only ever make past totals look larger than they were; when the reconstruction
 * would go below zero, {@code total} is null rather than clamped, because a clamped number is an invented one.
 */
@Service
public class FollowerGrowthService implements FollowerGrowth {

    private final FollowRepository follows;
    private final FollowerDailyStore daily;
    private final Clock clock;

    public FollowerGrowthService(FollowRepository follows, FollowerDailyStore daily, Clock clock) {
        this.follows = follows;
        this.daily = daily;
        this.clock = clock;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Day> dailySeries(UUID userId, int days) {
        int window = Math.min(Math.max(days, 1), MAX_DAYS);
        LocalDate today = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC);
        LocalDate from = today.minusDays(window - 1L);

        Map<LocalDate, Long> surviving = daily.survivingGainsByDay(userId, from, today);
        Map<LocalDate, FollowerDailyStore.Counts> counters = daily.countersByDay(userId, from, today);
        long running = follows.countFollowers(userId);

        // Walked newest-first so each day's total is the day after's minus that day's net, then reversed.
        List<Day> newestFirst = new ArrayList<>(window);
        boolean reconstructable = true;
        for (LocalDate day = today; !day.isBefore(from); day = day.minusDays(1)) {
            FollowerDailyStore.Counts counts = counters.getOrDefault(day, FollowerDailyStore.Counts.NONE);
            long gained = surviving.getOrDefault(day, 0L) + counts.gainedRemoved();
            long lost = counts.lost();
            long net = gained - lost;
            reconstructable = reconstructable && running >= 0;
            newestFirst.add(new Day(day, gained, lost, net, reconstructable ? running : null));
            running -= net;
        }
        Collections.reverse(newestFirst);
        return List.copyOf(newestFirst);
    }
}
