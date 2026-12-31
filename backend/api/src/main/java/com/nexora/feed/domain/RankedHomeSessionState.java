package com.nexora.feed.domain;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.nexora.feed.api.RankedHomePage.Continuation;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * Versioned, bounded server-side HOME continuation state. This stores only snapshot positions and
 * immutable page plans, never a rendered post or a cached authorization decision.
 */
public record RankedHomeSessionState(int format, List<Session> sessions) {
    static final int FORMAT = 1;
    static final int MAX_SESSIONS = 3;
    static final Duration LIFETIME = Duration.ofMinutes(10);
    static final Duration INACTIVE_AFTER = Duration.ofSeconds(120);
    static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_-]{43}");

    public RankedHomeSessionState {
        sessions = List.copyOf(sessions);
        if (format != FORMAT || sessions.size() > MAX_SESSIONS
                || sessions.stream().map(Session::id).distinct().count() != sessions.size()) {
            throw new IllegalArgumentException("Invalid ranked HOME state.");
        }
        HashSet<String> tokens = new HashSet<>();
        for (Session session : sessions) {
            for (PagePlan page : session.pages()) {
                if (page.token() != null && !tokens.add(page.token())) {
                    throw new IllegalArgumentException("Duplicate ranked HOME page token.");
                }
            }
            if (session.frontier() != null && !tokens.add(session.frontier())) {
                throw new IllegalArgumentException("Duplicate ranked HOME frontier.");
            }
        }
    }

    public static RankedHomeSessionState empty() {
        return new RankedHomeSessionState(FORMAT, List.of());
    }

    public Instant latestExpiry() {
        return sessions.stream().map(Session::expiresAt).max(Comparator.naturalOrder()).orElseThrow();
    }

    // Compact versioned internal field names keep the worst retained three-session state below
    // the store's existing 512 KiB bound, even with a page size of one.
    record PagePlan(@JsonProperty("t") String token, @JsonProperty("p") List<Integer> positions,
                    @JsonProperty("n") String next, @JsonProperty("v") int version,
                    @JsonProperty("r") RankingVariant variant, @JsonProperty("s") Continuation stop) {
        PagePlan {
            positions = List.copyOf(positions);
            if (token != null && !TOKEN.matcher(token).matches()
                    || next != null && !TOKEN.matcher(next).matches()
                    || (stop == Continuation.MORE) != (next != null)
                    || stop == null || version < 0 || new HashSet<>(positions).size() != positions.size()) {
                throw new IllegalArgumentException("Invalid ranked HOME page plan.");
            }
        }
    }

    record Session(UUID id, Instant createdAt, Instant expiresAt, Instant continuedAt, int limit,
                   RankedHomePlan.Snapshot snapshot, RankedHomePlan.Progress progress, String frontier,
                   List<PagePlan> pages) {
        Session {
            Objects.requireNonNull(id);
            Objects.requireNonNull(snapshot);
            Objects.requireNonNull(progress);
            pages = List.copyOf(pages);
            if (!createdAt.plus(LIFETIME).equals(expiresAt) || limit < 1 || limit > 100
                    || continuedAt != null && (continuedAt.isBefore(createdAt) || !continuedAt.isBefore(expiresAt))
                    || frontier != null && !TOKEN.matcher(frontier).matches()
                    || pages.isEmpty() || pages.size() > RankedHomePlan.MAX_SNAPSHOT + 1
                    || pages.getFirst().token() != null
                    || !Objects.equals(pages.getLast().next(), frontier)
                    || progress.primaryOffset() < 0 || progress.primaryOffset() > snapshot.ids().size()
                    || progress.pullOffset() < 0 || progress.pullOffset() > snapshot.pullPositions().size()
                    || progress.considered().size() > snapshot.ids().size()
                    || progress.pending().size() > 600
                    || new HashSet<>(progress.considered()).size() != progress.considered().size()
                    || new HashSet<>(progress.pending()).size() != progress.pending().size()
                    || !new HashSet<>(progress.considered()).containsAll(progress.pending())
                    || (frontier != null) != RankedHomePlan.hasMore(snapshot, progress)) {
                throw new IllegalArgumentException("Invalid ranked HOME session.");
            }
            HashSet<Integer> planned = new HashSet<>();
            for (int i = 0; i < pages.size(); i++) {
                PagePlan page = pages.get(i);
                if (page.positions().size() > limit
                        || page.version() != pages.getFirst().version() || page.variant() != pages.getFirst().variant()
                        || i > 0 && !Objects.equals(pages.get(i - 1).next(), page.token())) {
                    throw new IllegalArgumentException("Invalid ranked HOME page chain.");
                }
                for (int position : page.positions()) {
                    if (position < 0 || position >= snapshot.ids().size() || !planned.add(position)) {
                        throw new IllegalArgumentException("Invalid ranked HOME planned position.");
                    }
                }
            }
            for (int position : progress.considered()) {
                if (position < 0 || position >= snapshot.ids().size()) {
                    throw new IllegalArgumentException("Invalid ranked HOME considered position.");
                }
            }
            if (!new HashSet<>(progress.considered()).containsAll(planned)
                    || progress.pending().stream().anyMatch(planned::contains)) {
                throw new IllegalArgumentException("Invalid ranked HOME pending positions.");
            }
        }

        boolean expired(Instant now) {
            return !now.isBefore(expiresAt);
        }

        boolean inactive(Instant now) {
            return continuedAt == null || !continuedAt.isAfter(now.minus(INACTIVE_AFTER));
        }

        Optional<PagePlan> planned(String token) {
            return pages.stream().filter(page -> token.equals(page.token())).findFirst();
        }

        Session append(RankedHomePlan.Progress nextProgress, PagePlan page, Instant now) {
            if (!Objects.equals(frontier, page.token()) || frontier == null || expired(now)) {
                throw new IllegalArgumentException("Invalid ranked HOME successor.");
            }
            List<PagePlan> updated = new ArrayList<>(pages);
            updated.add(page);
            return new Session(id, createdAt, expiresAt, now, limit, snapshot, nextProgress, page.next(), updated);
        }

        Session accessed(Instant now) {
            if (expired(now)) {
                throw new IllegalArgumentException("Expired ranked HOME session.");
            }
            Instant latest = continuedAt != null && continuedAt.isAfter(now) ? continuedAt : now;
            return new Session(id, createdAt, expiresAt, latest, limit, snapshot, progress, frontier, pages);
        }
    }

    Optional<Session> sessionFor(String token, Instant now) {
        return sessions.stream().filter(session -> !session.expired(now))
                .filter(session -> token.equals(session.frontier()) || session.planned(token).isPresent())
                .findFirst();
    }

    RankedHomeSessionState replace(Session updated) {
        List<Session> next = sessions.stream().map(session -> session.id().equals(updated.id())
                ? updated : session).toList();
        return new RankedHomeSessionState(format, next);
    }

    /**
     * Only a new first page can retire another session under the cap. First-page-only refresh/prefetch
     * sessions retire first; recently continued sessions are protected. Absolute expiry never moves.
     */
    Optional<RankedHomeSessionState> add(Session fresh, Instant now) {
        List<Session> active = new ArrayList<>(sessions.stream().filter(s -> !s.expired(now)).toList());
        if (active.size() >= MAX_SESSIONS) {
            Comparator<Session> created = Comparator.comparing(Session::createdAt)
                    .thenComparing(s -> s.id().toString());
            Optional<Session> retire = active.stream().filter(s -> s.continuedAt() == null).min(created);
            if (retire.isEmpty()) {
                retire = active.stream().filter(s -> s.inactive(now))
                        .min(Comparator.comparing(Session::continuedAt).thenComparing(created));
            }
            if (retire.isEmpty()) {
                return Optional.empty();
            }
            active.remove(retire.orElseThrow());
        }
        active.add(fresh);
        return Optional.of(new RankedHomeSessionState(FORMAT, active));
    }
}
