package com.nexora.security.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.LinkReputation;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.platform.text.LinkHosts;
import com.nexora.security.infrastructure.LinkReputationStore;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Domain reputation: the {@link LinkReputation} lookup the write paths use, and the staff CRUD behind it.
 *
 * <h2>Matching</h2>
 * Each canonical host is matched against itself and every parent domain ({@link LinkHosts#candidates}), most
 * specific first, and the <b>most specific</b> entry decides. So {@code ALLOWED docs.host.test} beats
 * {@code BLOCKED host.test} for {@code docs.host.test} and nothing else. Expired entries are ignored. One query per
 * write, over the union of every candidate of every host in it.
 */
@Service
public class LinkReputationService implements LinkReputation {

    private static final Logger log = LoggerFactory.getLogger(LinkReputationService.class);

    private static final String ENDPOINT = "security.link-reputation.list";

    public enum Verdict { BLOCKED, SUSPICIOUS, ALLOWED }

    private final LinkReputationStore store;
    private final AuditRecorder audit;
    private final SignedCursor cursors;
    private final MeterRegistry meters;
    private final Clock clock;

    public LinkReputationService(LinkReputationStore store, AuditRecorder audit, SignedCursor cursors,
                                 MeterRegistry meters, Clock clock) {
        this.store = store;
        this.audit = audit;
        this.cursors = cursors;
        this.meters = meters;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ lookup

    @Override
    @Transactional(readOnly = true)
    public Assessment assess(Collection<String> canonicalHosts) {
        if (canonicalHosts == null || canonicalHosts.isEmpty()) {
            return Assessment.CLEAN;
        }
        Set<String> candidates = new LinkedHashSet<>();
        for (String host : canonicalHosts) {
            candidates.addAll(LinkHosts.candidates(host));
        }
        Map<String, String> verdicts = new HashMap<>();
        try {
            for (LinkReputationStore.Row row : store.liveFor(candidates, clock.instant())) {
                verdicts.put(row.domain(), row.verdict());
            }
        } catch (RuntimeException e) {
            // Caught here rather than in LinkGuard: an exception leaving this @Transactional method would mark the
            // caller's write transaction rollback-only, and the "allow on failure" rule would then fail the post at
            // commit instead. Allowing is the documented failure direction (LinkGuard).
            meters.counter("nexora_link_reputation_failures_total").increment();
            log.warn("Link reputation lookup failed; treating {} host(s) as clean: {}", canonicalHosts.size(),
                    e.getMessage());
            return Assessment.CLEAN;
        }
        Assessment result = decide(canonicalHosts, verdicts);
        if (result.isBlocked() || result.isSuspicious()) {
            meters.counter("nexora_link_reputation_hits_total", "verdict",
                    result.isBlocked() ? "BLOCKED" : "SUSPICIOUS").increment();
        }
        return result;
    }

    /** The pure decision, for tests: most specific entry wins per host. */
    static Assessment decide(Collection<String> hosts, Map<String, String> verdictByDomain) {
        List<String> blocked = new ArrayList<>();
        List<String> suspicious = new ArrayList<>();
        for (String host : hosts) {
            for (String candidate : LinkHosts.candidates(host)) {
                String verdict = verdictByDomain.get(candidate);
                if (verdict == null) {
                    continue;
                }
                if (Verdict.BLOCKED.name().equals(verdict)) {
                    blocked.add(candidate);
                } else if (Verdict.SUSPICIOUS.name().equals(verdict)) {
                    suspicious.add(candidate);
                }
                break;
            }
        }
        return new Assessment(blocked, blocked.isEmpty() ? suspicious : List.of());
    }

    /** What a URL or host would be judged as right now, and which entry decided it. For the staff console. */
    @Transactional(readOnly = true)
    public CheckResult check(String urlOrHost) {
        String host = LinkHosts.hostOf(urlOrHost).orElseThrow(() ->
                NexoraException.validation("url", "INVALID_HOST", "That isn't a link or a domain we can read."));
        List<String> candidates = LinkHosts.candidates(host);
        Map<String, LinkReputationStore.Row> byDomain = new HashMap<>();
        for (LinkReputationStore.Row row : store.liveFor(candidates, clock.instant())) {
            byDomain.put(row.domain(), row);
        }
        for (String candidate : candidates) {
            LinkReputationStore.Row row = byDomain.get(candidate);
            if (row != null) {
                return new CheckResult(host, candidates, row.verdict(), toView(row));
            }
        }
        return new CheckResult(host, candidates, "NONE", null);
    }

    // ------------------------------------------------------------------ staff CRUD

    @Transactional(readOnly = true)
    public Page<Entry> list(NexoraPrincipal viewer, String verdict, String domainContains, String cursor, int limit) {
        String verdictFilter = verdict == null ? null : parseVerdict(verdict).name();
        String contains = domainContains == null || domainContains.isBlank()
                ? null : domainContains.strip().toLowerCase(Locale.ROOT);
        int capped = Math.clamp(limit, 1, 100);
        String filter = SignedCursor.filterHash(verdictFilter, contains);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), ENDPOINT, filter);
        List<LinkReputationStore.Row> rows = store.list(verdictFilter, contains,
                decoded.map(Cursor::sortKeyAsInstant).orElse(null), decoded.map(Cursor::lastId).orElse(null),
                capped + 1);
        String next = null;
        if (rows.size() > capped) {
            rows = rows.subList(0, capped);
            LinkReputationStore.Row last = rows.getLast();
            next = cursors.encode(Cursor.ofInstant(last.createdAt(), last.id(), viewer.userId(), ENDPOINT, filter,
                    clock.instant()));
        }
        return Page.of(rows.stream().map(LinkReputationService::toView).toList(), next);
    }

    @Transactional(readOnly = true)
    public Entry read(UUID id) {
        return store.find(id).map(LinkReputationService::toView)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
    }

    @Transactional
    public Entry create(NexoraPrincipal actor, String rawDomain, String verdict, String reason, Instant expiresAt) {
        String domain = canonicalDomain(rawDomain);
        Verdict parsed = parseVerdict(verdict);
        requireFutureExpiry(expiresAt);
        store.lockDomain(domain);
        if (store.findByDomain(domain).isPresent()) {
            throw new NexoraException(ErrorCode.CONFLICT, "That domain is already on the list. Edit the entry instead.");
        }
        UUID id = Uuid7.generate();
        Instant now = clock.instant();
        store.insert(id, domain, parsed.name(), reason.strip(), actor.userId(), now, expiresAt);
        audit.record(AuditRecorder.Entry.write(actor, "security.link-reputation.created", "LINK_DOMAIN", id, null,
                reason, Map.of(), stateOf(domain, parsed.name(), expiresAt)));
        log.warn("Link reputation {} added for {} by {}", parsed, domain, actor.userId());
        return read(id);
    }

    @Transactional
    public Entry update(NexoraPrincipal actor, UUID id, String verdict, String reason, Instant expiresAt,
                        boolean clearExpiry) {
        LinkReputationStore.Row existing = store.findForUpdate(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        String nextVerdict = verdict == null ? existing.verdict() : parseVerdict(verdict).name();
        Instant nextExpiry = clearExpiry ? null : expiresAt == null ? existing.expiresAt() : expiresAt;
        if (expiresAt != null) {
            requireFutureExpiry(expiresAt);
        }
        String nextReason = reason == null || reason.isBlank() ? existing.reason() : reason.strip();
        if (!store.update(id, nextVerdict, nextReason, nextExpiry, clock.instant())) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        audit.record(AuditRecorder.Entry.write(actor, "security.link-reputation.updated", "LINK_DOMAIN", id, null,
                nextReason, stateOf(existing.domain(), existing.verdict(), existing.expiresAt()),
                stateOf(existing.domain(), nextVerdict, nextExpiry)));
        return read(id);
    }

    @Transactional
    public void delete(NexoraPrincipal actor, UUID id, String reason) {
        LinkReputationStore.Row existing = store.findForUpdate(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (!store.delete(id)) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        audit.record(AuditRecorder.Entry.write(actor, "security.link-reputation.deleted", "LINK_DOMAIN", id, null,
                reason, stateOf(existing.domain(), existing.verdict(), existing.expiresAt()), Map.of()));
    }

    /**
     * The stored form of a staff-supplied domain: the same {@link LinkHosts} normalisation the write path uses, and
     * at least two labels, so a single typo cannot put a whole TLD on the list.
     */
    static String canonicalDomain(String raw) {
        String domain = LinkHosts.hostOf(raw).orElseThrow(() ->
                NexoraException.validation("domain", "INVALID_HOST", "That isn't a domain we can read."));
        if (!domain.startsWith("[") && domain.indexOf('.') < 0) {
            throw NexoraException.validation("domain", "TOO_BROAD",
                    "Add a domain, not a top-level suffix — for example example.com.");
        }
        return domain;
    }

    private static Verdict parseVerdict(String raw) {
        try {
            return Verdict.valueOf(raw.strip().toUpperCase(Locale.ROOT));
        } catch (RuntimeException e) {
            throw NexoraException.validation("verdict", "UNKNOWN", "Choose BLOCKED, SUSPICIOUS or ALLOWED.");
        }
    }

    private void requireFutureExpiry(Instant expiresAt) {
        if (expiresAt != null && !expiresAt.isAfter(clock.instant())) {
            throw NexoraException.validation("expiresAt", "IN_THE_PAST", "An expiry has to be in the future.");
        }
    }

    private static Map<String, Object> stateOf(String domain, String verdict, Instant expiresAt) {
        Map<String, Object> state = new LinkedHashMap<>();
        state.put("domain", domain);
        state.put("verdict", verdict);
        state.put("expiresAt", expiresAt == null ? "" : expiresAt.toString());
        return state;
    }

    private static Entry toView(LinkReputationStore.Row row) {
        return new Entry(row.id(), row.domain(), row.verdict(), row.reason(), row.createdBy(), row.createdAt(),
                row.updatedAt(), row.expiresAt());
    }

    // ------------------------------------------------------------------ types

    public record Entry(UUID id, String domain, String verdict, String reason, UUID createdBy, Instant createdAt,
                        Instant updatedAt, Instant expiresAt) {
    }

    /**
     * @param host       the canonical host the input normalised to
     * @param candidates the host and the parent domains that were checked, most specific first
     * @param verdict    BLOCKED / SUSPICIOUS / ALLOWED, or NONE when nothing matched
     * @param matched    the entry that decided, or null
     */
    public record CheckResult(String host, List<String> candidates, String verdict, Entry matched) {
    }
}
