package com.nexora.feed.domain;

import com.nexora.feed.api.RankedHomeContinuationCapability;
import com.nexora.feed.api.RankedHomePage;
import com.nexora.feed.api.RankedHomePage.Continuation;
import com.nexora.feed.infrastructure.PullAuthorRepository;
import com.nexora.feed.infrastructure.RankedHomeContinuationStore;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Additive bounded HOME browsing session. Existing timestamp feeds do not call this service.
 * The candidate universe is an ordered retained snapshot; ranking remains the existing merged
 * window ranker. Page plans are acknowledged by the continuation store before any cursor is returned.
 */
@Service
public class RankedHomeContinuationService implements RankedHomeContinuationCapability {
    private static final int CAS_ATTEMPTS = 4;
    private final FeedService feed;
    private final TimelineEntryRepository timeline;
    private final PullAuthorRepository pullAuthors;
    private final RankedHomeContinuationStore store;
    private final RateLimiter rateLimiter;
    private final NexoraProperties.Feed config;
    private final NexoraProperties.Limits limits;
    private final Clock clock;
    private final boolean enabled;
    private final SecureRandom random = new SecureRandom();

    public RankedHomeContinuationService(FeedService feed, TimelineEntryRepository timeline,
                                         PullAuthorRepository pullAuthors, RankedHomeContinuationStore store,
                                         RateLimiter rateLimiter, NexoraProperties properties, Clock clock,
                                         @Value("${NEXORA_FEED_RANKED_HOME_CONTINUATION_ENABLED:false}") boolean enabled) {
        this.feed = feed;
        this.timeline = timeline;
        this.pullAuthors = pullAuthors;
        this.store = store;
        this.rateLimiter = rateLimiter;
        this.config = properties.feed();
        this.limits = properties.limits();
        this.clock = clock;
        this.enabled = enabled;
    }

    @Override
    public boolean available() {
        return enabled && config.timelineMaxEntriesPerUser() <= RankedHomePlan.MAX_SNAPSHOT
                && config.pullAuthorLimit() <= RankedHomePlan.MAX_PULL_AUTHORS;
    }

    @Transactional(readOnly = true)
    public RankedHomePage read(NexoraPrincipal viewer, String cursor, int limit) {
        if (!available()) {
            throw unavailable();
        }
        if (limit < 1 || limit > limits.pageSizeMax()) {
            throw NexoraException.validation("limit", "INVALID", "Choose a supported feed page size.");
        }
        if (cursor != null && !RankedHomeSessionState.TOKEN.matcher(cursor).matches()) {
            throw invalid();
        }
        UUID owner = viewer.userId();
        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_POST_LISTS, RateLimiter.userKey(owner));
        return cursor == null ? start(viewer, limit) : continueFrom(viewer, cursor, limit);
    }

    private RankedHomePage start(NexoraPrincipal viewer, int limit) {
        UUID owner = viewer.userId();
        // Even a terminal first page is a v2 read, not a silent fallback when continuation is unavailable.
        RankedHomeContinuationStore.Loaded loaded = store.read(owner);
        Instant created = clock.instant();
        int cap = config.timelineMaxEntriesPerUser();
        List<UUID> pull = pullAuthors.findAuthorIds(owner);
        var snapshot = RankedHomePlan.snapshot(timeline.rankedHomeSnapshot(owner, Limit.of(cap + 1)),
                new LinkedHashSet<>(pull.stream().limit(config.pullAuthorLimit()).toList()), cap);
        Planned plan = plan(viewer, snapshot, RankedHomePlan.Progress.start(), limit, null);
        var page = plan.page();
        if (page.next() == null) {
            return served(render(viewer, snapshot, page), page);
        }

        var fresh = new RankedHomeSessionState.Session(UUID.randomUUID(), created,
                created.plus(RankedHomeSessionState.LIFETIME), null, limit, snapshot, plan.progress(),
                page.next(), List.of(page));
        for (int attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
            Instant now = clock.instant();
            if (fresh.expired(now)) {
                throw unavailable();
            }
            RankedHomeSessionState updated = loaded.state().add(fresh, now)
                    .orElseThrow(() -> new NexoraException(ErrorCode.RATE_LIMITED));
            RankedHomePage result = render(viewer, snapshot, page);
            Instant commit = clock.instant();
            if (fresh.expired(commit)) {
                throw unavailable();
            }
            if (store.replace(owner, loaded, updated, commit)) {
                return served(result, page);
            }
            loaded = store.read(owner);
        }
        throw unavailable();
    }

    private RankedHomePage continueFrom(NexoraPrincipal viewer, String cursor, int limit) {
        UUID owner = viewer.userId();
        for (int attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
            RankedHomeContinuationStore.Loaded loaded = store.read(owner);
            Instant now = clock.instant();
            var current = loaded.state().sessionFor(cursor, now).orElseThrow(RankedHomeContinuationService::invalid);
            if (current.limit() != limit) {
                throw invalid();
            }
            var first = current.pages().getFirst();
            feed.requirePinnedHomePolicy(viewer, first.version(), first.variant());

            var replay = current.planned(cursor);
            Planned successor = replay.isEmpty()
                    ? plan(viewer, current.snapshot(), current.progress(), limit, cursor)
                    : null;
            RankedHomeSessionState.PagePlan page = replay.orElseGet(() -> successor.page());
            RankedHomePage result = render(viewer, current.snapshot(), page);

            Instant commit = clock.instant();
            if (current.expired(commit)) {
                throw invalid();
            }
            var updatedSession = replay.isPresent() ? current.accessed(commit)
                    : current.append(successor.progress(), page, commit);
            if (store.replace(owner, loaded, loaded.state().replace(updatedSession), commit)) {
                return served(result, page);
            }
            // Another continuation/refresh won. Re-read the exact winning plan or expiry, never skip ahead.
        }
        throw unavailable();
    }

    private record Planned(RankedHomePlan.Progress progress, RankedHomeSessionState.PagePlan page) {}

    private Planned plan(NexoraPrincipal viewer, RankedHomePlan.Snapshot snapshot,
                         RankedHomePlan.Progress starting, int limit, String cursor) {
        RankedHomePlan.Progress progress = starting;
        if (progress.pending().isEmpty() && RankedHomePlan.hasMore(snapshot, progress)) {
            var window = RankedHomePlan.nextWindow(snapshot, progress, limit);
            var rows = snapshot.idsAt(window.candidates());
            var ranked = starting.considered().isEmpty() ? feed.rankCurrentHomeWindow(viewer, rows)
                    : feed.rankPinnedHomeWindow(viewer, rows, starting.rankingVersion(), starting.variant());
            progress = RankedHomePlan.ranked(window, positions(snapshot, window.candidates(), ranked.ids()),
                    ranked.version(), ranked.variant());
        }
        var selected = feed.selectCurrentHomePage(viewer, snapshot.idsAt(progress.pending()), limit);
        List<Integer> selectedPositions = positions(snapshot, progress.pending(), selected.ids());
        progress = RankedHomePlan.consume(progress, selected.consumed());

        boolean more = RankedHomePlan.hasMore(snapshot, progress);
        Continuation stop = more ? Continuation.MORE
                : snapshot.retainedLimit() ? Continuation.RETAINED_LIMIT : Continuation.EXHAUSTED;
        var page = new RankedHomeSessionState.PagePlan(cursor, selectedPositions, more ? nextToken() : null,
                progress.rankingVersion(), progress.variant(), stop);
        return new Planned(progress, page);
    }

    private RankedHomePage render(NexoraPrincipal viewer, RankedHomePlan.Snapshot snapshot,
                                  RankedHomeSessionState.PagePlan page) {
        var projected = feed.renderCurrentHomePage(viewer, snapshot.idsAt(page.positions()), page.version());
        return new RankedHomePage(RankedHomePage.Kind.HOME, projected.items(), page.next(),
                projected.followedSharePercent(), page.version(), page.stop());
    }

    private RankedHomePage served(RankedHomePage result, RankedHomeSessionState.PagePlan page) {
        feed.rankedHomePageServed(page.variant(), result.items().size());
        return result;
    }

    private static List<Integer> positions(RankedHomePlan.Snapshot snapshot, List<Integer> allowed, List<UUID> ids) {
        Map<UUID, Integer> positions = new HashMap<>();
        for (int position : allowed) {
            positions.put(snapshot.ids().get(position), position);
        }
        List<Integer> result = new ArrayList<>(ids.size());
        for (UUID id : ids) {
            Integer position = positions.get(id);
            if (position == null) {
                throw unavailable();
            }
            result.add(position);
        }
        return result;
    }

    private String nextToken() {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private static NexoraException invalid() {
        return new NexoraException(ErrorCode.INVALID_CURSOR);
    }

    private static NexoraException unavailable() {
        return new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
    }
}
