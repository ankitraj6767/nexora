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
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * What the link-preview worker decides for one claimed row, with the network replaced by a recording fake.
 *
 * <p>The ordering is the security property: reputation is asked <em>before</em> anything is fetched, so a blocked or
 * suspicious link never produces an outbound request at all.
 */
class LinkPreviewWorkerTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();
    private static final String HTML = "<head><meta property=og:title content=Title>"
            + "<meta property=og:image content=https://img.bad.test/x.png></head>";

    private final LinkPreviewStore store = Mockito.mock(LinkPreviewStore.class);
    private final LinkReputation reputation = Mockito.mock(LinkReputation.class);
    @SuppressWarnings("unchecked")
    private final ObjectProvider<LinkReputation> reputationProvider = Mockito.mock(ObjectProvider.class);
    private final LinkPreviewProperties properties = new LinkPreviewProperties(true, Duration.ofSeconds(2), 10, 3,
            Duration.ofMinutes(5), Duration.ofDays(7));
    private final List<String> fetched = new ArrayList<>();

    private LinkPreviewWorker worker(LinkPreviewWorker.Fetcher fetcher) {
        when(reputationProvider.getIfAvailable()).thenReturn(reputation);
        return new LinkPreviewWorker(store, properties, reputationProvider, Clock.fixed(NOW, ZoneOffset.UTC),
                url -> {
                    fetched.add(url);
                    return fetcher.getText(url);
                });
    }

    @Test
    @DisplayName("a blocked or suspicious domain is settled BLOCKED without any request")
    void reputationBeforeNetwork() {
        when(reputation.assess(anyCollection())).thenReturn(
                new LinkReputation.Assessment(List.of(), List.of("spam.test")));
        LinkPreviewWorker worker = worker(url -> Optional.of(HTML));

        LinkPreviewWorker.Outcome outcome = worker.process(row("https://spam.test/", "spam.test", 1));

        assertThat(outcome).isEqualTo(LinkPreviewWorker.Outcome.BLOCKED);
        assertThat(fetched).isEmpty();
        verify(store).settle(any(), eq("BLOCKED"), eq(NOW));
    }

    @Test
    @DisplayName("an http link is requested over https, and a clean page is stored")
    void fetchesOverHttpsAndStores() {
        when(reputation.assess(anyCollection())).thenReturn(LinkReputation.Assessment.CLEAN);
        LinkPreviewWorker worker = worker(url -> Optional.of(
                "<head><meta property=og:title content=Hello></head>"));

        LinkPreviewWorker.Outcome outcome = worker.process(row("http://ok.test/a", "ok.test", 1));

        assertThat(outcome).isEqualTo(LinkPreviewWorker.Outcome.OK);
        assertThat(fetched).containsExactly("https://ok.test/a");
        ArgumentCaptor<LinkPreviewStore.Unfurled> stored = ArgumentCaptor.forClass(LinkPreviewStore.Unfurled.class);
        verify(store).complete(any(), stored.capture(), eq(NOW), eq(NOW.plus(Duration.ofDays(7))));
        assertThat(stored.getValue().title()).isEqualTo("Hello");
    }

    @Test
    @SuppressWarnings("unchecked")
    @DisplayName("an og:image on a refused host is dropped, and the rest of the preview kept")
    void refusedImageHostIsDropped() {
        when(reputation.assess(anyCollection())).thenAnswer(call -> {
            String host = ((java.util.Collection<String>) call.getArgument(0)).iterator().next();
            return host.endsWith("bad.test")
                    ? new LinkReputation.Assessment(List.of(host), List.of())
                    : LinkReputation.Assessment.CLEAN;
        });
        LinkPreviewWorker worker = worker(url -> Optional.of(HTML));

        worker.process(row("https://ok.test/", "ok.test", 1));

        ArgumentCaptor<LinkPreviewStore.Unfurled> stored = ArgumentCaptor.forClass(LinkPreviewStore.Unfurled.class);
        verify(store).complete(any(), stored.capture(), any(), any());
        assertThat(stored.getValue().title()).isEqualTo("Title");
        assertThat(stored.getValue().imageUrl()).isNull();
    }

    @Test
    @DisplayName("a transport failure retries, and settles FAILED once attempts are spent")
    void transientFailuresAreBounded() {
        when(reputation.assess(anyCollection())).thenReturn(LinkReputation.Assessment.CLEAN);
        LinkPreviewWorker worker = worker(url -> {
            throw new IOException("reset");
        });

        assertThat(worker.process(row("https://ok.test/", "ok.test", 1)))
                .isEqualTo(LinkPreviewWorker.Outcome.RETRY);
        verify(store).retryAt(any(), eq(NOW.plus(Duration.ofMinutes(5))));

        assertThat(worker.process(row("https://ok.test/", "ok.test", 3)))
                .isEqualTo(LinkPreviewWorker.Outcome.FAILED);
        verify(store).settle(any(), eq("FAILED"), eq(NOW));
    }

    @Test
    @DisplayName("a failing reputation lookup defers the fetch rather than fetching unassessed")
    void reputationOutageDefers() {
        when(reputation.assess(anyCollection())).thenThrow(new IllegalStateException("db down"));
        LinkPreviewWorker worker = worker(url -> Optional.of(HTML));

        assertThat(worker.process(row("https://ok.test/", "ok.test", 1)))
                .isEqualTo(LinkPreviewWorker.Outcome.RETRY);
        assertThat(fetched).isEmpty();
    }

    @Test
    @DisplayName("a page with nothing to show settles FAILED rather than storing an empty card")
    void emptyPageFails() {
        when(reputation.assess(anyCollection())).thenReturn(LinkReputation.Assessment.CLEAN);
        LinkPreviewWorker worker = worker(url -> Optional.of("<html><body>no head</body></html>"));

        assertThat(worker.process(row("https://ok.test/", "ok.test", 1)))
                .isEqualTo(LinkPreviewWorker.Outcome.FAILED);
        verify(store, never()).complete(any(), any(), any(), any());
    }

    private static LinkPreviewStore.Claimed row(String url, String domain, int attempts) {
        UUID id = Uuid7.generate();
        return new LinkPreviewStore.Claimed(id, url, domain, attempts);
    }
}
