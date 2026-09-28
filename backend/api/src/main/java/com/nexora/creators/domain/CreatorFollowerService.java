package com.nexora.creators.domain;

import com.nexora.creators.api.CreatorFollowerSeries;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.FollowerGrowth;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

/**
 * The creator follower chart: a thin read over {@code socialgraph.api.FollowerGrowth} for the caller's own account.
 *
 * <p>Owner-only by construction, like the rest of {@code /creators/me}: the account is the session's, never a
 * parameter, so there is no id to substitute.
 */
@Service
public class CreatorFollowerService {

    /** Default window, matching the chart's "last 30 days". */
    static final int DEFAULT_DAYS = 30;

    private final FollowerGrowth growth;

    public CreatorFollowerService(FollowerGrowth growth) {
        this.growth = growth;
    }

    /**
     * @param days window length; defaults to {@value #DEFAULT_DAYS} and is clamped to {@code 1..}
     *             {@link FollowerGrowth#MAX_DAYS} rather than refused, the same way the dashboard clamps its window
     */
    @Transactional(readOnly = true)
    public CreatorFollowerSeries forCaller(NexoraPrincipal actor, Integer days) {
        int window = days == null || days <= 0 ? DEFAULT_DAYS : Math.min(days, FollowerGrowth.MAX_DAYS);
        List<FollowerGrowth.Day> series = growth.dailySeries(actor.userId(), window);
        List<CreatorFollowerSeries.Point> points = series.stream()
                .map(day -> new CreatorFollowerSeries.Point(day.date(), day.gained(), day.lost(), day.net(),
                        day.total()))
                .toList();
        FollowerGrowth.Day last = series.get(series.size() - 1);
        return new CreatorFollowerSeries(series.get(0).date(), last.date(),
                last.total() == null ? 0 : last.total(), points);
    }
}
