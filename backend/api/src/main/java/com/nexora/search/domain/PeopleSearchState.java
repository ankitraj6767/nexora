package com.nexora.search.domain;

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

/** Stores only initially visible candidate ids and opaque page tokens; no query or hit projection. */
public record PeopleSearchState(int format, List<Session> sessions) {
    static final int MAX_SESSIONS = 3;
    static final int MAX_CANDIDATES = 500;
    static final Duration LIFETIME = Duration.ofMinutes(10);
    static final Duration INACTIVE_AFTER = Duration.ofSeconds(120);
    static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_-]{43}");

    public PeopleSearchState {
        sessions = List.copyOf(sessions);
        var ids = new HashSet<UUID>();
        var tokens = new HashSet<String>();
        if (format != 1 || sessions.size() > MAX_SESSIONS) {
            throw new IllegalArgumentException("Invalid search state.");
        }
        for (var session : sessions) {
            if (!ids.add(session.id()) || !session.tokens().stream().allMatch(tokens::add)) {
                throw new IllegalArgumentException("Duplicate search session.");
            }
        }
    }

    public static PeopleSearchState empty() {
        return new PeopleSearchState(1, List.of());
    }

    public Instant latestExpiry() {
        return sessions.stream().map(Session::expiresAt).max(Comparator.naturalOrder()).orElseThrow();
    }

    public record Session(UUID id, Instant createdAt, Instant expiresAt, Instant continuedAt,
                          String fingerprint, boolean fuzzy, boolean retainedLimit, int limit,
                          List<UUID> ids, List<String> tokens) {
        public Session {
            Objects.requireNonNull(id);
            Objects.requireNonNull(createdAt);
            Objects.requireNonNull(expiresAt);
            ids = List.copyOf(ids);
            tokens = List.copyOf(tokens);
            if (!createdAt.plus(LIFETIME).equals(expiresAt)
                    || continuedAt != null && (continuedAt.isBefore(createdAt) || !continuedAt.isBefore(expiresAt))
                    || fingerprint == null || !TOKEN.matcher(fingerprint).matches()
                    || limit < 1 || limit > 100 || ids.isEmpty() || ids.size() > MAX_CANDIDATES
                    || new HashSet<>(ids).size() != ids.size()
                    || tokens.size() != (ids.size() + limit - 1) / limit
                    || tokens.stream().anyMatch(token -> !TOKEN.matcher(token).matches())
                    || new HashSet<>(tokens).size() != tokens.size()) {
                throw new IllegalArgumentException("Invalid search session.");
            }
        }

        boolean expired(Instant now) {
            return !now.isBefore(expiresAt);
        }

        boolean inactive(Instant now) {
            return continuedAt == null || !continuedAt.isAfter(now.minus(INACTIVE_AFTER));
        }

        List<UUID> slice(int page) {
            int from = page * limit;
            return ids.subList(from, Math.min(from + limit, ids.size()));
        }

        Session accessed(Instant now) {
            Instant latest = continuedAt != null && continuedAt.isAfter(now) ? continuedAt : now;
            return new Session(id, createdAt, expiresAt, latest, fingerprint, fuzzy, retainedLimit, limit,
                    ids, tokens);
        }
    }

    Optional<Session> find(String token, Instant now) {
        return sessions.stream().filter(s -> !s.expired(now) && s.tokens().contains(token)).findFirst();
    }

    Optional<PeopleSearchState> add(Session fresh, Instant now) {
        var current = new ArrayList<>(sessions.stream().filter(s -> !s.expired(now)).toList());
        if (current.size() == MAX_SESSIONS) {
            var evict = current.stream().filter(s -> s.inactive(now))
                    .min(Comparator.comparing((Session s) -> s.continuedAt() == null ? s.createdAt() : s.continuedAt())
                            .thenComparing(Session::id));
            if (evict.isEmpty()) {
                return Optional.empty();
            }
            current.remove(evict.orElseThrow());
        }
        current.add(fresh);
        return Optional.of(new PeopleSearchState(1, current));
    }

    PeopleSearchState replace(Session session, Instant now) {
        return new PeopleSearchState(1, sessions.stream().filter(s -> !s.expired(now))
                .map(s -> s.id().equals(session.id()) ? session : s).toList());
    }
}
