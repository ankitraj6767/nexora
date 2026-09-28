package com.nexora.creators.domain;

import com.nexora.creators.api.CreatorFollowerSeries;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.FollowerGrowth;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.LocalDate;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** {@code GET /creators/me/followers/series}: the caller's own account, never another. */
@DisplayName("creator follower series")
class CreatorFollowerServiceTest {

    private final FollowerGrowth growth = Mockito.mock(FollowerGrowth.class);
    private final CreatorFollowerService service = new CreatorFollowerService(growth);
    private final UUID me = Uuid7.generate();
    private final NexoraPrincipal actor = new NexoraPrincipal(me, Uuid7.generate(), Set.of(), Set.of(),
            NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
            Set.of("pwd"), null, null, "en", "IN");

    private static final LocalDate D1 = LocalDate.of(2026, 9, 17);
    private static final LocalDate D2 = LocalDate.of(2026, 9, 18);

    @Test
    @DisplayName("reads the caller's own series and passes each day through")
    void ownSeries() {
        when(growth.dailySeries(eq(me), anyInt())).thenReturn(List.of(
                new FollowerGrowth.Day(D1, 2, 1, 1, 41L),
                new FollowerGrowth.Day(D2, 3, 0, 3, 44L)));

        CreatorFollowerSeries series = service.forCaller(actor, 2);

        verify(growth).dailySeries(me, 2);
        assertThat(series.from()).isEqualTo(D1);
        assertThat(series.to()).isEqualTo(D2);
        assertThat(series.followers()).isEqualTo(44L);
        assertThat(series.days()).containsExactly(
                new CreatorFollowerSeries.Point(D1, 2, 1, 1, 41L),
                new CreatorFollowerSeries.Point(D2, 3, 0, 3, 44L));
    }

    @Test
    @DisplayName("defaults to 30 days and clamps to the port's ceiling")
    void window() {
        when(growth.dailySeries(eq(me), anyInt())).thenReturn(List.of(new FollowerGrowth.Day(D2, 0, 0, 0, 0L)));
        service.forCaller(actor, null);
        verify(growth).dailySeries(me, 30);
        service.forCaller(actor, 1_000);
        verify(growth).dailySeries(me, FollowerGrowth.MAX_DAYS);
    }
}
