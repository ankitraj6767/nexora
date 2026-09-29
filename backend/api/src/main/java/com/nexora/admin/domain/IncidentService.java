package com.nexora.admin.domain;

import com.nexora.admin.infrastructure.IncidentStore;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * The system incident log ({@code admin_incident}, V1070): staff CRUD, minus delete.
 *
 * <h2>Lifecycle</h2>
 * {@code OPEN → MITIGATED → RESOLVED}, with the timestamps following the status rather than being typed in:
 * <ul>
 *   <li>to {@code MITIGATED} stamps {@code mitigatedAt} (once);</li>
 *   <li>to {@code RESOLVED} stamps {@code resolvedAt}, and {@code mitigatedAt} too if it was skipped;</li>
 *   <li>back to {@code OPEN} or {@code MITIGATED} from {@code RESOLVED} is a relapse — the same incident, re-opened —
 *       and clears {@code resolvedAt}; back to {@code OPEN} from {@code MITIGATED} clears {@code mitigatedAt}, because
 *       the impact resumed.</li>
 * </ul>
 * {@code startedAt} may be set (incidents are often declared after they began) but never in the future and never
 * after the incident was mitigated or resolved.
 *
 * <h2>No delete</h2>
 * An incident opened in error is resolved with a summary saying so. The log is what an incident review reads, and a
 * record that can vanish is one nobody can rely on. Every write is audited with the state before and after, so the
 * history lives in {@code security_audit_event} while this table holds the current state.
 */
@Service
public class IncidentService {

    private static final Logger log = LoggerFactory.getLogger(IncidentService.class);

    private static final String ENDPOINT = "admin.incidents.list";
    static final Set<String> SEVERITIES = Set.of("SEV1", "SEV2", "SEV3", "SEV4");
    static final Set<String> STATUSES = Set.of("OPEN", "MITIGATED", "RESOLVED");
    private static final Set<String> FILTERS = Set.of("OPEN", "MITIGATED", "RESOLVED", "UNRESOLVED");
    static final int TITLE_MAX = 200;
    static final int SUMMARY_MAX = 4000;
    /** Clock skew tolerated on a supplied start time before it counts as "in the future". */
    private static final Duration FUTURE_TOLERANCE = Duration.ofMinutes(5);

    private final IncidentStore store;
    private final AuditRecorder audit;
    private final SignedCursor cursors;
    private final Clock clock;

    public IncidentService(IncidentStore store, AuditRecorder audit, SignedCursor cursors, Clock clock) {
        this.store = store;
        this.audit = audit;
        this.cursors = cursors;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ reads

    /** @param status OPEN, MITIGATED, RESOLVED or UNRESOLVED (open or mitigated); all when absent */
    @Transactional(readOnly = true)
    public Page<View> list(NexoraPrincipal viewer, String status, String cursor, int limit) {
        String filter = status == null || status.isBlank() ? null : status.strip().toUpperCase(Locale.ROOT);
        if (filter != null && !FILTERS.contains(filter)) {
            throw NexoraException.validation("status", "UNKNOWN",
                    "Status is OPEN, MITIGATED, RESOLVED or UNRESOLVED.");
        }
        int capped = Math.clamp(limit, 1, 100);
        String filterHash = SignedCursor.filterHash(filter);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), ENDPOINT, filterHash);
        List<IncidentStore.Row> rows = store.list(filter,
                decoded.map(Cursor::sortKeyAsInstant).orElse(null), decoded.map(Cursor::lastId).orElse(null),
                capped + 1);
        String next = null;
        if (rows.size() > capped) {
            rows = rows.subList(0, capped);
            IncidentStore.Row last = rows.getLast();
            next = cursors.encode(Cursor.ofInstant(last.startedAt(), last.id(), viewer.userId(), ENDPOINT,
                    filterHash, clock.instant()));
        }
        return Page.of(rows.stream().map(IncidentService::view).toList(), next);
    }

    @Transactional(readOnly = true)
    public View read(UUID id) {
        return view(store.find(id).orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND)));
    }

    /** Unresolved counts for the overview. Every status and severity present, zeros included. */
    @Transactional(readOnly = true)
    public Summary summary() {
        Map<String, Map<String, Long>> counts = store.unresolvedCounts();
        Map<String, Long> bySeverity = new LinkedHashMap<>();
        for (String severity : List.of("SEV1", "SEV2", "SEV3", "SEV4")) {
            bySeverity.put(severity, 0L);
        }
        long open = 0;
        long mitigated = 0;
        for (Map.Entry<String, Map<String, Long>> status : counts.entrySet()) {
            for (Map.Entry<String, Long> severity : status.getValue().entrySet()) {
                bySeverity.merge(severity.getKey(), severity.getValue(), Long::sum);
                if ("OPEN".equals(status.getKey())) {
                    open += severity.getValue();
                } else {
                    mitigated += severity.getValue();
                }
            }
        }
        return new Summary(open, mitigated, Map.copyOf(bySeverity));
    }

    // ------------------------------------------------------------------ writes

    @Transactional
    public View create(NexoraPrincipal actor, Draft draft) {
        Instant now = clock.instant();
        String title = title(draft.title());
        String severity = severity(draft.severity());
        Instant startedAt = draft.startedAt() == null ? now : draft.startedAt();
        if (startedAt.isAfter(now.plus(FUTURE_TOLERANCE))) {
            throw NexoraException.validation("startedAt", "IN_THE_FUTURE", "An incident can't start in the future.");
        }
        IncidentStore.Row row = new IncidentStore.Row(Uuid7.generate(), title, severity, "OPEN", startedAt, null,
                null, summary(draft.summary()), runbook(draft.runbookId()), actor.userId(), now, actor.userId(), now);
        store.insert(row);
        audit.record(AuditRecorder.Entry.write(actor, "admin.incident.opened", "INCIDENT", row.id(), null,
                title, Map.of(), stateOf(row)));
        log.warn("Incident {} ({}) opened by {}", row.id(), severity, actor.userId());
        return view(row);
    }

    /** A partial update: absent fields are unchanged; {@code clearRunbook} removes the runbook link. */
    @Transactional
    public View update(NexoraPrincipal actor, UUID id, Patch patch) {
        IncidentStore.Row existing = store.findForUpdate(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        Instant now = clock.instant();
        IncidentStore.Row changed = apply(existing, patch, actor.userId(), now);
        if (sameContent(existing, changed)) {
            // Nothing moved: no write, no audit row, no touched updated_at.
            return view(existing);
        }
        store.update(changed);
        audit.record(AuditRecorder.Entry.write(actor,
                existing.status().equals(changed.status())
                        ? "admin.incident.updated"
                        : "OPEN".equals(changed.status())
                        ? "admin.incident.reopened"
                        : "admin.incident." + changed.status().toLowerCase(Locale.ROOT),
                "INCIDENT", id, null, changed.title(), stateOf(existing), stateOf(changed)));
        if (!existing.status().equals(changed.status())) {
            log.warn("Incident {} moved {} -> {} by {}", id, existing.status(), changed.status(), actor.userId());
        }
        return view(changed);
    }

    /**
     * The lifecycle rule, applied. Pure, so it can be tested without a store: see the class javadoc for the
     * timestamps each transition sets and clears.
     */
    static IncidentStore.Row apply(IncidentStore.Row existing, Patch patch, UUID actorId, Instant now) {
        String title = patch.title() != null ? title(patch.title()) : existing.title();
        String severity = patch.severity() != null ? severity(patch.severity()) : existing.severity();
        String summary = patch.summary() != null ? summary(patch.summary()) : existing.summary();
        String runbook = patch.clearRunbook() ? null
                : patch.runbookId() != null ? runbook(patch.runbookId()) : existing.runbookId();
        String status = patch.status() != null ? status(patch.status()) : existing.status();

        Instant mitigatedAt = existing.mitigatedAt();
        Instant resolvedAt = existing.resolvedAt();
        switch (status) {
            case "OPEN" -> {
                mitigatedAt = null;
                resolvedAt = null;
            }
            case "MITIGATED" -> {
                mitigatedAt = mitigatedAt == null ? now : mitigatedAt;
                resolvedAt = null;
            }
            case "RESOLVED" -> {
                mitigatedAt = mitigatedAt == null ? now : mitigatedAt;
                resolvedAt = resolvedAt == null ? now : resolvedAt;
            }
            default -> throw new IllegalStateException("unreachable: " + status);
        }

        Instant startedAt = patch.startedAt() != null ? patch.startedAt() : existing.startedAt();
        if (startedAt.isAfter(now.plus(FUTURE_TOLERANCE))) {
            throw NexoraException.validation("startedAt", "IN_THE_FUTURE", "An incident can't start in the future.");
        }
        if ((mitigatedAt != null && startedAt.isAfter(mitigatedAt))
                || (resolvedAt != null && startedAt.isAfter(resolvedAt))) {
            throw NexoraException.validation("startedAt", "AFTER_MITIGATION",
                    "The start can't be after the incident was mitigated or resolved.");
        }
        return new IncidentStore.Row(existing.id(), title, severity, status, startedAt, mitigatedAt, resolvedAt,
                summary, runbook, existing.createdBy(), existing.createdAt(), actorId, now);
    }

    // ------------------------------------------------------------------ validation

    private static String title(String raw) {
        String title = raw == null ? "" : raw.strip();
        if (title.isEmpty() || title.length() > TITLE_MAX) {
            throw NexoraException.validation("title", "LENGTH", "A title is 1 to " + TITLE_MAX + " characters.");
        }
        return title;
    }

    private static String severity(String raw) {
        String severity = raw == null ? "" : raw.strip().toUpperCase(Locale.ROOT);
        if (!SEVERITIES.contains(severity)) {
            throw NexoraException.validation("severity", "UNKNOWN", "Severity is SEV1, SEV2, SEV3 or SEV4.");
        }
        return severity;
    }

    private static String status(String raw) {
        String status = raw.strip().toUpperCase(Locale.ROOT);
        if (!STATUSES.contains(status)) {
            throw NexoraException.validation("status", "UNKNOWN", "Status is OPEN, MITIGATED or RESOLVED.");
        }
        return status;
    }

    /** Blank clears the summary. */
    private static String summary(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String summary = raw.strip();
        if (summary.length() > SUMMARY_MAX) {
            throw NexoraException.validation("summary", "TOO_LONG",
                    "The summary is at most " + SUMMARY_MAX + " characters.");
        }
        return summary;
    }

    /** {@code RB-NN}, as in {@code docs/operations/RUNBOOKS.md}; matches the V1070 check. Blank means none. */
    static String runbook(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String id = raw.strip().toUpperCase(Locale.ROOT);
        boolean shaped = id.length() >= 5 && id.length() <= 6 && id.startsWith("RB-")
                && id.substring(3).chars().allMatch(Character::isDigit);
        if (!shaped) {
            throw NexoraException.validation("runbookId", "INVALID", "A runbook id looks like RB-07.");
        }
        return id;
    }

    /** Whether an update would change anything an operator can see, ignoring who touched it and when. */
    static boolean sameContent(IncidentStore.Row a, IncidentStore.Row b) {
        return java.util.Objects.equals(a.title(), b.title())
                && java.util.Objects.equals(a.severity(), b.severity())
                && java.util.Objects.equals(a.status(), b.status())
                && java.util.Objects.equals(a.startedAt(), b.startedAt())
                && java.util.Objects.equals(a.mitigatedAt(), b.mitigatedAt())
                && java.util.Objects.equals(a.resolvedAt(), b.resolvedAt())
                && java.util.Objects.equals(a.summary(), b.summary())
                && java.util.Objects.equals(a.runbookId(), b.runbookId());
    }

    private static Map<String, Object> stateOf(IncidentStore.Row row) {
        Map<String, Object> state = new LinkedHashMap<>();
        state.put("title", row.title());
        state.put("severity", row.severity());
        state.put("status", row.status());
        state.put("startedAt", row.startedAt().toString());
        state.put("mitigatedAt", row.mitigatedAt() == null ? "" : row.mitigatedAt().toString());
        state.put("resolvedAt", row.resolvedAt() == null ? "" : row.resolvedAt().toString());
        state.put("runbookId", row.runbookId() == null ? "" : row.runbookId());
        // The summary's length rather than its text: it is free text, and the audit row records that it changed.
        state.put("summaryLength", row.summary() == null ? 0 : row.summary().length());
        return state;
    }

    private static View view(IncidentStore.Row row) {
        return new View(row.id(), row.title(), row.severity(), row.status(), row.startedAt(), row.mitigatedAt(),
                row.resolvedAt(), row.summary(), row.runbookId(), row.createdBy(), row.createdAt(), row.updatedBy(),
                row.updatedAt());
    }

    // ------------------------------------------------------------------ types

    public record Draft(String title, String severity, Instant startedAt, String summary, String runbookId) {
    }

    /** Null means unchanged; a blank summary clears it; {@code clearRunbook} removes the link. */
    public record Patch(String title, String severity, String status, Instant startedAt, String summary,
                        String runbookId, boolean clearRunbook) {
    }

    public record View(UUID id, String title, String severity, String status, Instant startedAt, Instant mitigatedAt,
                       Instant resolvedAt, String summary, String runbookId, UUID createdBy, Instant createdAt,
                       UUID updatedBy, Instant updatedAt) {
    }

    /**
     * @param open       incidents with status OPEN
     * @param mitigated  incidents with status MITIGATED (impact stopped, not yet resolved)
     * @param bySeverity unresolved (open + mitigated) incidents by severity, every severity present
     */
    public record Summary(long open, long mitigated, Map<String, Long> bySeverity) {
    }
}
