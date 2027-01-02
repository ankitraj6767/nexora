package com.nexora.search.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.search.api.PeopleSearchContinuationCapability;
import com.nexora.search.api.PeopleSearchPage;
import com.nexora.search.api.PeopleSearchPage.Continuation;
import com.nexora.search.api.SearchResults;
import com.nexora.search.infrastructure.PeopleSearchContinuationStore;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/** Immutable, bounded ranked snapshot for authenticated People and Creators searches. */
@Service
public class PeopleSearchContinuationService implements PeopleSearchContinuationCapability {
    private static final int CAS_ATTEMPTS = 4;
    private static final int RECHECK_BATCH = 100;
    private final SearchService search;
    private final PeopleSearchContinuationStore store;
    private final Clock clock;
    private final boolean enabled;
    private final SecureRandom random = new SecureRandom();

    public PeopleSearchContinuationService(SearchService search, PeopleSearchContinuationStore store, Clock clock,
            @Value("${NEXORA_SEARCH_PEOPLE_CONTINUATION_ENABLED:false}") boolean enabled) {
        this.search = search;
        this.store = store;
        this.clock = clock;
        this.enabled = enabled;
    }

    @Override
    public boolean available() {
        return enabled;
    }

    @Transactional
    public PeopleSearchPage read(NexoraPrincipal viewer, String rawQuery, int requestedLimit,
            SearchFilters.PeopleFilters filters, boolean creators, String cursor) {
        if (!enabled) {
            throw unavailable();
        }
        String term = SearchService.normalise(rawQuery);
        int limit = search.cappedPageSize(requestedLimit);
        if (cursor != null && !PeopleSearchState.TOKEN.matcher(cursor).matches()) {
            throw invalid();
        }
        search.consumeBudget(viewer);
        return cursor == null ? start(viewer, term, limit, filters, creators)
                : continueFrom(viewer, term, limit, filters, creators, cursor);
    }

    private PeopleSearchPage start(NexoraPrincipal viewer, String term, int limit,
            SearchFilters.PeopleFilters filters, boolean creators) {
        long started = System.nanoTime();
        UUID owner = viewer.userId();
        var loaded = store.read(owner);
        Instant created = clock.instant();
        int candidateLimit = PeopleSearchState.MAX_CANDIDATES;
        int firstWindow = SearchService.unpagedPeopleCandidateLimit(limit);
        boolean fuzzy = false;
        var candidates = search.peopleSnapshotCandidates(viewer, term, filters, false, candidateLimit + 1, null);
        var first = search.gateUsers(viewer, candidates.subList(0, Math.min(firstWindow, candidates.size())),
                limit + 1, term, false);
        if (first.isEmpty() && com.nexora.platform.text.LinearScanner.codePointLength(term) >= 3) {
            fuzzy = true;
            candidates = search.peopleSnapshotCandidates(viewer, term, filters, true, candidateLimit + 1, null);
            first = search.gateUsers(viewer, candidates.subList(0, Math.min(firstWindow, candidates.size())),
                    limit + 1, term, true);
        }
        boolean retainedLimit = candidates.size() > candidateLimit;
        candidates = candidates.subList(0, Math.min(candidateLimit, candidates.size()));
        var selected = List.copyOf(first.subList(0, Math.min(limit, first.size())));
        int consumed = Math.min(firstWindow, candidates.size());
        if (selected.size() == limit) {
            UUID last = selected.getLast().id();
            for (int i = 0; i < consumed; i++) {
                if (candidates.get(i).getEntityId().equals(last)) {
                    consumed = i + 1;
                    break;
                }
            }
        }
        // Never retain initially withheld identities. Preserve the existing first window and gate all
        // remaining candidates in bounded batches, preserving the selected ranking and fallback mode.
        var tail = new ArrayList<UUID>();
        for (int offset = consumed; offset < candidates.size(); offset += RECHECK_BATCH) {
            var batch = candidates.subList(offset, Math.min(offset + RECHECK_BATCH, candidates.size()));
            search.gateUsers(viewer, batch, batch.size(), term, fuzzy)
                    .forEach(hit -> tail.add(hit.id()));
        }
        if (tail.isEmpty()) {
            search.recordQuery(viewer, term, filters.kind() == SearchFilters.PeopleFilters.Kind.ANY ? "USERS" : "CREATORS", selected.size(), started);
            return terminal(selected, retainedLimit);
        }
        UUID id = UUID.randomUUID();
        var tokens = new ArrayList<String>();
        for (int offset = 0; offset < tail.size(); offset += limit) {
            byte[] bytes = new byte[32];
            random.nextBytes(bytes);
            tokens.add(Base64.getUrlEncoder().withoutPadding().encodeToString(bytes));
        }
        var session = new PeopleSearchState.Session(id, created, created.plus(PeopleSearchState.LIFETIME), null,
                fingerprint(id, term, filters, creators, limit), fuzzy, retainedLimit, limit, tail, tokens);
        for (int attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
            Instant now = clock.instant();
            if (session.expired(now)) {
                throw unavailable();
            }
            var updated = loaded.state().add(session, now)
                    .orElseThrow(() -> new NexoraException(ErrorCode.RATE_LIMITED));
            if (store.replace(owner, loaded, updated, now)) {
                search.recordQuery(viewer, term, filters.kind() == SearchFilters.PeopleFilters.Kind.ANY ? "USERS" : "CREATORS", selected.size(), started);
                return new PeopleSearchPage(selected, tokens.getFirst(), Continuation.MORE);
            }
            loaded = store.read(owner);
        }
        throw unavailable();
    }

    private PeopleSearchPage continueFrom(NexoraPrincipal viewer, String term, int limit,
            SearchFilters.PeopleFilters filters, boolean creators, String cursor) {
        UUID owner = viewer.userId();
        for (int attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
            var loaded = store.read(owner);
            var session = loaded.state().find(cursor, clock.instant()).orElseThrow(PeopleSearchContinuationService::invalid);
            if (session.limit() != limit || !session.fingerprint().equals(
                    fingerprint(session.id(), term, filters, creators, limit))) {
                throw invalid();
            }
            int page = session.tokens().indexOf(cursor);
            var ids = session.slice(page);
            // Current SQL match and filters, current identity/bio and the existing profile/searchability gate.
            // Mutable popularity may change the query result order, never the retained page order.
            Map<UUID, SearchDocumentEntity> current = search.peopleSnapshotCandidates(viewer, term, filters,
                    session.fuzzy(), ids.size(), ids).stream().collect(Collectors.toMap(
                    SearchDocumentEntity::getEntityId, Function.identity()));
            var ordered = ids.stream().map(current::get).filter(java.util.Objects::nonNull).toList();
            var hits = search.gateUsers(viewer, ordered, limit, term, session.fuzzy());
            Instant now = clock.instant();
            if (session.expired(now)) {
                throw invalid();
            }
            if (store.replace(owner, loaded, loaded.state().replace(session.accessed(now), now), now)) {
                return page + 1 == session.tokens().size() ? terminal(hits, session.retainedLimit())
                        : new PeopleSearchPage(hits, session.tokens().get(page + 1), Continuation.MORE);
            }
        }
        throw unavailable();
    }

    private static PeopleSearchPage terminal(List<SearchResults.Hit> hits, boolean retainedLimit) {
        return new PeopleSearchPage(hits, null,
                retainedLimit ? Continuation.RETAINED_LIMIT : Continuation.EXHAUSTED);
    }

    private static String fingerprint(UUID salt, String term, SearchFilters.PeopleFilters filters,
            boolean creators, int limit) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(
                    (salt + ":" + creators + ":" + limit + ":" + filters.verifiedOnly() + ":" + filters.kind()
                            + ":" + term).getBytes(StandardCharsets.UTF_8));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    private static NexoraException invalid() {
        return new NexoraException(ErrorCode.INVALID_CURSOR);
    }

    private static NexoraException unavailable() {
        return new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
    }
}
