package com.nexora.posts.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.LinkReputation;
import com.nexora.posts.infrastructure.LinkPreviewStore;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Refreshing expired link-preview cards: in place, after new links, keeping the old card through failures until the
 * configured limit.
 */
class LinkPreviewRefreshTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();

    private final LinkPreviewStore store = Mockito.mock(LinkPreviewStore.class);
    private final LinkReputation reputation = Mockito.mock(LinkReputation.class);
    @SuppressWarnings("unchecked")
    private final ObjectProvider<LinkReputation> reputationProvider = Mockito.mock(ObjectProvider.class);
    /** batch 10, refresh batch 4, 3 refresh failures allowed. */
    private final LinkPreviewProperties properties = new LinkPreviewProperties(true, Duration.ofSeconds(2), 10, 3,
            Duration.ofMinutes(5), Duration.ofDays(7), 4, 3);
    private final List<String> fetched = new ArrayList<>();

    private LinkPreviewWorker worker(LinkPreviewWorker.Fetcher fetcher) {
        when(reputationProvider.getIfAvailable()).thenReturn(reputation);
        when(reputation.assess(anyCollection())).thenReturn(LinkReputation.Assessment.CLEAN);
        return new LinkPreviewWorker(store, properties, reputationProvider, Clock.fixed(NOW, ZoneOffset.UTC),
                url -> {
                    fetched.add(url);
                    return fetcher.getText(url);
                });
    }

    private static LinkPreviewStore.Claimed expired(int attempt) {
        return new LinkPreviewStore.Claimed(Uuid7.generate(), "https://ok.test/a", "ok.test", attempt, true);
    }

    @Test
    @DisplayName("a successful refresh replaces the card in place and pushes expiry out")
    void refreshInPlace() {
        LinkPreviewWorker worker = worker(url -> Optional.of("<head><meta property=og:title content=New></head>"));
        LinkPreviewStore.Claimed row = expired(1);

        assertThat(worker.process(row)).isEqualTo(LinkPreviewWorker.Outcome.OK);

        ArgumentCaptor<LinkPreviewStore.Unfurled> card = ArgumentCaptor.forClass(LinkPreviewStore.Unfurled.class);
        verify(store).refreshed(eq(row.id()), card.capture(), eq(NOW), eq(NOW.plus(Duration.ofDays(7))));
        assertThat(card.getValue().title()).isEqualTo("New");
        verify(store, never()).complete(any(), any(), any(), any());
    }

    @Test
    @DisplayName("a failed refresh keeps the old card and retries; the Nth consecutive failure retires it")
    void failuresKeepTheCardUntilTheLimit() {
        LinkPreviewWorker worker = worker(url -> {
            throw new IOException("timeout");
        });

        assertThat(worker.process(expired(1))).isEqualTo(LinkPreviewWorker.Outcome.RETRY);
        assertThat(worker.process(expired(2))).isEqualTo(LinkPreviewWorker.Outcome.RETRY);
        verify(store, Mockito.times(2)).refreshFailed(any(), eq(NOW.plus(Duration.ofMinutes(5))));
        verify(store, never()).retire(any(), any(), any());

        LinkPreviewStore.Claimed third = expired(3);
        assertThat(worker.process(third)).isEqualTo(LinkPreviewWorker.Outcome.FAILED);
        verify(store).retire(third.id(), "FAILED", NOW);
        // A PENDING-row settle is never used on a refresh: it is guarded on PENDING and would do nothing.
        verify(store, never()).settle(any(), any(), any());
    }

    @Test
    @DisplayName("a page that stopped unfurling counts as a refresh failure, not an immediate retirement")
    void emptyPageIsAFailure() {
        LinkPreviewWorker worker = worker(url -> Optional.of("<html><body>redesign</body></html>"));

        assertThat(worker.process(expired(1))).isEqualTo(LinkPreviewWorker.Outcome.RETRY);
        verify(store).refreshFailed(any(), any());
    }

    @Test
    @DisplayName("a domain refused on refresh loses its card at once, without a request")
    void refusedOnRefresh() {
        LinkPreviewWorker worker = worker(url -> Optional.of("<head><meta property=og:title content=X></head>"));
        when(reputation.assess(anyCollection())).thenReturn(
                new LinkReputation.Assessment(List.of("ok.test"), List.of()));
        LinkPreviewStore.Claimed row = expired(1);

        assertThat(worker.process(row)).isEqualTo(LinkPreviewWorker.Outcome.BLOCKED);
        verify(store).retire(row.id(), "BLOCKED", NOW);
        assertThat(fetched).isEmpty();
    }

    @Test
    @DisplayName("refresh is claimed only with the room new links leave, and never more than the refresh batch")
    void lowerPriority() {
        LinkPreviewWorker worker = worker(url -> Optional.empty());
        List<LinkPreviewStore.Claimed> eightPending = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            eightPending.add(new LinkPreviewStore.Claimed(Uuid7.generate(), "https://p.test/" + i, "p.test", 1));
        }
        when(store.claim(any(), any(), eq(10))).thenReturn(eightPending);
        when(store.claimExpired(any(), any(), anyInt())).thenReturn(List.of());

        worker.fetchPending();
        verify(store).claimExpired(any(), any(), eq(2));

        Mockito.reset(store);
        when(store.claim(any(), any(), eq(10))).thenReturn(List.of());
        when(store.claimExpired(any(), any(), anyInt())).thenReturn(List.of());
        worker.fetchPending();
        verify(store).claimExpired(any(), any(), eq(4));

        Mockito.reset(store);
        List<LinkPreviewStore.Claimed> full = new ArrayList<>(eightPending);
        full.addAll(eightPending.subList(0, 2));
        when(store.claim(any(), any(), eq(10))).thenReturn(full);
        worker.fetchPending();
        verify(store, never()).claimExpired(any(), any(), anyInt());
    }

    @Test
    @DisplayName("defaults: the pre-refresh constructor still yields sane refresh settings")
    void defaults() {
        LinkPreviewProperties legacy = new LinkPreviewProperties(true, null, 0, 0, null, null);
        assertThat(legacy.refreshBatchSize()).isEqualTo(5);
        assertThat(legacy.maxRefreshFailures()).isEqualTo(3);
    }
}
