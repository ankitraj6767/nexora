package com.nexora.posts.domain;

import com.nexora.platform.http.SafeHttpClient;
import com.nexora.platform.security.LinkReputation;
import com.nexora.platform.text.LinkHosts;
import com.nexora.posts.infrastructure.LinkPreviewStore;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * Fetches queued link previews and records what it found.
 *
 * <h2>One fetch path, and it is the safe one</h2>
 * Every request goes through {@link SafeHttpClient}: https only (an {@code http://} link is upgraded, never fetched
 * in the clear), port 443 only, every resolved address checked against the private and metadata ranges, redirects
 * followed by hand with each hop re-validated, a hard 512 KB body ceiling and the configured per-host timeout. This
 * class adds nothing that loosens any of that; the client is built here with its defaults plus the timeout.
 *
 * <h2>Reputation before the network</h2>
 * The link's host is assessed through {@link LinkReputation} — the {@code platform} port the {@code security} module
 * implements, so no import of {@code security} is needed — before anything is fetched. {@code BLOCKED} and
 * {@code SUSPICIOUS} both settle the row as {@code BLOCKED} without a request: a suspicious link is allowed in a post
 * and demoted in the feed, and a rich card is the opposite of demotion. The {@code og:image} host is assessed too,
 * and a blocked or suspicious one drops the image rather than the whole preview. An unavailable or failing
 * reputation lookup is treated as transient and retried — unlike the write-time {@code LinkGuard}, which fails open
 * so posting never breaks, nothing here is urgent enough to fetch unassessed.
 *
 * <p>Redirect targets are not re-assessed; {@code SafeHttpClient} does not expose the hops. A clean shortener that
 * redirects to a blocked domain therefore unfurls. The post itself is still subject to {@code LinkGuard} on its own
 * text, and a reported card is removable by removing the post.
 *
 * <h2>Never the image</h2>
 * Only the {@code og:image} URL is stored, and clients load it from the site directly. The server never fetches it,
 * so this is not an image proxy and cannot be turned into one.
 *
 * <h2>Refresh</h2>
 * A settled {@code OK} card is refetched once its {@code expires_at} passes, in place and at lower priority than new
 * links ({@link LinkPreviewStore#claimExpired}). The same reputation check and fetch policy apply. A refresh that
 * fails keeps the old card and retries; {@code maxRefreshFailures} in a row retire it. A domain refused on refresh
 * loses its card at once.
 *
 * <h2>No transaction, on purpose</h2>
 * Each store call is one self-contained statement, so no connection or lock is held across a fetch. The claim's lease
 * is what keeps two workers — the API and {@code nexora-workers} both run this when enabled — off the same row.
 */
@Component
@ConditionalOnProperty(name = "nexora.posts.link-previews.enabled", havingValue = "true")
public class LinkPreviewWorker {

    private static final Logger log = LoggerFactory.getLogger(LinkPreviewWorker.class);

    private final LinkPreviewStore store;
    private final LinkPreviewProperties properties;
    private final ObjectProvider<LinkReputation> reputation;
    private final Clock clock;
    private final Fetcher fetcher;

    /** The one network call, as a seam so the worker's decisions can be tested without a socket. */
    @FunctionalInterface
    interface Fetcher {
        Optional<String> getText(String url) throws IOException, InterruptedException;
    }

    @org.springframework.beans.factory.annotation.Autowired
    public LinkPreviewWorker(LinkPreviewStore store,
                             LinkPreviewProperties properties,
                             ObjectProvider<LinkReputation> reputation,
                             ObjectProvider<MeterRegistry> meters,
                             Clock clock) {
        this(store, properties, reputation, clock,
                new SafeHttpClient(meters.getIfAvailable(SimpleMeterRegistry::new),
                        new SafeHttpClient.Settings(false, Set.of(443), properties.timeout()))::getText);
    }

    LinkPreviewWorker(LinkPreviewStore store, LinkPreviewProperties properties,
                      ObjectProvider<LinkReputation> reputation, Clock clock, Fetcher fetcher) {
        this.store = store;
        this.properties = properties;
        this.reputation = reputation;
        this.clock = clock;
        this.fetcher = fetcher;
    }

    /** One pass: claim a batch, fetch each, settle each. Never lets an exception kill the scheduler thread. */
    @Scheduled(fixedDelayString = "${nexora.posts.link-previews.interval-ms:5000}",
            initialDelayString = "${nexora.posts.link-previews.initial-delay-ms:15000}")
    public void fetchPending() {
        try {
            Instant now = clock.instant();
            // The lease covers the worst case for the batch — every row timing out on every redirect hop — so a row
            // is never re-claimed while this pass may still be working on it.
            Instant leaseUntil = now.plus(properties.timeout().multipliedBy(4L * properties.batchSize()))
                    .plusSeconds(30);
            List<LinkPreviewStore.Claimed> claimed = new java.util.ArrayList<>(
                    store.claim(now, leaseUntil, properties.batchSize()));
            // Refresh is the lower priority: expired cards are claimed only with the room new links left, and never
            // more than refreshBatchSize. A backlog of pending links therefore starves refresh, which is the right
            // way round — a stale card still renders, a pending one renders nothing.
            int room = Math.min(properties.refreshBatchSize(), properties.batchSize() - claimed.size());
            if (room > 0) {
                claimed.addAll(store.claimExpired(now, leaseUntil, room));
            }
            for (LinkPreviewStore.Claimed row : claimed) {
                if (Thread.currentThread().isInterrupted()) {
                    return;
                }
                process(row);
            }
        } catch (RuntimeException e) {
            log.error("Link preview pass failed", e);
        }
    }

    /** What happened to one row. Package-private for the test. */
    enum Outcome { OK, BLOCKED, FAILED, RETRY }

    Outcome process(LinkPreviewStore.Claimed row) {
        Instant now = clock.instant();
        String host = Optional.ofNullable(row.domain())
                .or(() -> LinkHosts.hostOf(row.normalizedUrl()))
                .orElse(null);
        if (host == null) {
            terminal(row, "FAILED", now);
            return Outcome.FAILED;
        }

        // Re-assessed on every refresh, not only the first fetch: a domain that has since been listed BLOCKED or
        // SUSPICIOUS loses its card now rather than keeping a rich unfurl until it happens to fail.
        Verdict verdict = assess(host);
        if (verdict == Verdict.UNKNOWN) {
            return retryOrFail(row, now);
        }
        if (verdict == Verdict.REFUSE) {
            terminal(row, "BLOCKED", now);
            return Outcome.BLOCKED;
        }

        String fetchUrl = LinkPreviewUrls.fetchUrl(row.normalizedUrl());
        Optional<String> body;
        try {
            body = fetcher.getText(fetchUrl);
        } catch (SafeHttpClient.BlockedRequestException e) {
            // A control refused it: a private address, a disallowed port, a redirect loop, a body over the ceiling.
            // Permanent for this URL; logged by reason only, since the URL is user content.
            log.debug("Link preview {} refused by the fetch policy: {}", row.id(), e.reason());
            terminal(row, "BLOCKED", now);
            return Outcome.BLOCKED;
        } catch (IOException e) {
            log.debug("Link preview {} fetch failed: {}", row.id(), e.getClass().getSimpleName());
            return retryOrFail(row, now);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return retryOrFail(row, now);
        }
        if (body.isEmpty()) {
            // Non-2xx. A 404 today is a 404 tomorrow; a 503 might not be — one retry budget covers both.
            return retryOrFail(row, now);
        }

        LinkPreviewParser.Parsed parsed = LinkPreviewParser.parse(body.get(), URI.create(fetchUrl));
        if (parsed.isEmpty()) {
            if (row.refresh()) {
                // A page that used to unfurl and now does not may be mid-redesign; the old card is still the best
                // answer until it has failed maxRefreshFailures times in a row.
                return refreshFailure(row, now);
            }
            store.settle(row.id(), "FAILED", now);
            return Outcome.FAILED;
        }
        String image = parsed.imageUrl();
        if (image != null) {
            String imageHost = LinkHosts.hostOf(image).orElse(null);
            if (imageHost == null || assess(imageHost) != Verdict.ALLOW) {
                image = null;
            }
        }
        LinkPreviewStore.Unfurled unfurled = new LinkPreviewStore.Unfurled(parsed.title(), parsed.description(),
                parsed.siteName(), image);
        if (row.refresh()) {
            store.refreshed(row.id(), unfurled, now, now.plus(properties.refreshAfter()));
        } else {
            store.complete(row.id(), unfurled, now, now.plus(properties.refreshAfter()));
        }
        return Outcome.OK;
    }

    /** Settles a row that will not be fetched again: PENDING rows are settled, expired OK cards retired. */
    private void terminal(LinkPreviewStore.Claimed row, String status, Instant now) {
        if (row.refresh()) {
            store.retire(row.id(), status, now);
        } else {
            store.settle(row.id(), status, now);
        }
    }

    /**
     * A refresh that did not produce a card. The old card keeps rendering and the row is retried after
     * {@code retryAfter}, until {@code maxRefreshFailures} consecutive failures retire it as {@code FAILED}.
     */
    private Outcome refreshFailure(LinkPreviewStore.Claimed row, Instant now) {
        if (row.attempts() >= properties.maxRefreshFailures()) {
            store.retire(row.id(), "FAILED", now);
            return Outcome.FAILED;
        }
        store.refreshFailed(row.id(), now.plus(properties.retryAfter()));
        return Outcome.RETRY;
    }

    private Outcome retryOrFail(LinkPreviewStore.Claimed row, Instant now) {
        if (row.refresh()) {
            return refreshFailure(row, now);
        }
        if (row.attempts() >= properties.maxAttempts()) {
            store.settle(row.id(), "FAILED", now);
            return Outcome.FAILED;
        }
        store.retryAt(row.id(), now.plus(properties.retryAfter()));
        return Outcome.RETRY;
    }

    private enum Verdict { ALLOW, REFUSE, UNKNOWN }

    private Verdict assess(String host) {
        LinkReputation source = reputation.getIfAvailable();
        if (source == null) {
            // No reputation list in this deployment at all (it is optional in platform): there is nothing to wait
            // for, and SafeHttpClient's own controls still apply.
            return Verdict.ALLOW;
        }
        try {
            LinkReputation.Assessment assessment = source.assess(List.of(host));
            return assessment.isBlocked() || assessment.isSuspicious() ? Verdict.REFUSE : Verdict.ALLOW;
        } catch (RuntimeException e) {
            log.warn("Link reputation lookup failed; deferring a link preview: {}", e.getMessage());
            return Verdict.UNKNOWN;
        }
    }
}
