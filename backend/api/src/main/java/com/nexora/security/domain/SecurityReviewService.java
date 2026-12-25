package com.nexora.security.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.platform.security.signal.SignalType;
import com.nexora.security.infrastructure.AccountRiskStore;
import com.nexora.security.infrastructure.SecuritySignalStore;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * The staff security review surface: the signal list, triage, and the four summary tiles.
 *
 * <p>Nothing here exposes {@code subject_hash}. A signal about an address or a login identifier is shown as a
 * {@code KEY} subject with no value; the hash is peppered, and handing it to a browser would let anybody holding a
 * dictionary of addresses test them offline.
 */
@Service
public class SecurityReviewService {

    private static final String ENDPOINT = "security.signals.list";
    private static final Duration MAX_SUMMARY_WINDOW = Duration.ofDays(30);

    /** The summary groups, and the signal types each one counts. */
    public enum Group {
        SUSPICIOUS_LOGINS(SignalType.SUSPICIOUS_LOGIN, SignalType.LOGIN_FAILURE_BURST, SignalType.CREDENTIAL_STUFFING),
        SUSPECTED_BOTS(SignalType.REGISTRATION_CLUSTER, SignalType.SIGNUP_VELOCITY_DEVICE,
                SignalType.DUPLICATE_CONTENT, SignalType.FOLLOW_CHURN, SignalType.BLOCKED_LINK,
                SignalType.SUSPICIOUS_LINK),
        ATO_SEQUENCES(SignalType.ATO_SEQUENCE),
        RATE_LIMIT_VIOLATIONS(SignalType.RATE_LIMIT_VIOLATION);

        private final List<SignalType> types;

        Group(SignalType... types) {
            this.types = List.of(types);
        }

        public List<SignalType> types() {
            return types;
        }
    }

    private final SecuritySignalStore signals;
    private final AccountRiskStore risk;
    private final AuditRecorder audit;
    private final SignedCursor cursors;
    private final Clock clock;

    public SecurityReviewService(SecuritySignalStore signals, AccountRiskStore risk, AuditRecorder audit,
                                 SignedCursor cursors, Clock clock) {
        this.signals = signals;
        this.risk = risk;
        this.audit = audit;
        this.cursors = cursors;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public Page<SignalView> list(NexoraPrincipal viewer, Query query, String cursor, int limit) {
        List<String> types = parseTypes(query.types());
        String status = query.status() == null ? null : parseStatus(query.status());
        int capped = Math.clamp(limit, 1, 100);
        SecuritySignalStore.Filter filter = new SecuritySignalStore.Filter(types, status, query.subjectUserId(),
                blankToNull(query.detector()), query.since(), query.minScore());
        String hash = SignedCursor.filterHash(types, status, query.subjectUserId(), filter.detector(),
                query.since(), query.minScore());
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), ENDPOINT, hash);
        List<SecuritySignalStore.SignalRow> rows = signals.list(filter,
                decoded.map(Cursor::sortKeyAsInstant).orElse(null), decoded.map(Cursor::lastId).orElse(null),
                capped + 1);
        String next = null;
        if (rows.size() > capped) {
            rows = rows.subList(0, capped);
            SecuritySignalStore.SignalRow last = rows.getLast();
            next = cursors.encode(Cursor.ofInstant(last.lastSeenAt(), last.id(), viewer.userId(), ENDPOINT, hash,
                    clock.instant()));
        }
        return Page.of(rows.stream().map(SecurityReviewService::toView).toList(), next);
    }

    @Transactional(readOnly = true)
    public SignalView read(UUID id) {
        return signals.find(id).map(SecurityReviewService::toView)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
    }

    /**
     * Acknowledges ("real, being handled") or dismisses ("not abuse") a signal.
     *
     * <p>A dismissed signal stops counting towards its account's score, so the account is queued for rescoring.
     */
    @Transactional
    public SignalView triage(NexoraPrincipal actor, UUID id, String outcome, String note) {
        // Read under the write lock so duplicate outcomes stay idempotent and the audit before-state
        // belongs to the actual prior decision, not an earlier observation by another reviewer.
        SecuritySignalStore.SignalRow row = signals.findForUpdate(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (outcome.equals(row.status())) {
            return toView(row);
        }
        if (!signals.triage(id, outcome, actor.userId(), note, clock.instant())) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        if (row.subjectUserId() != null) {
            risk.markStale(List.of(row.subjectUserId()));
        }
        audit.record(AuditRecorder.Entry.write(actor,
                "ACKNOWLEDGED".equals(outcome) ? "security.signal.acknowledged" : "security.signal.dismissed",
                "SECURITY_SIGNAL", id, row.subjectUserId(), note,
                Map.of("status", row.status()), Map.of("status", outcome, "type", row.type())));
        return read(id);
    }

    @Transactional(readOnly = true)
    public Summary summary(Duration window, int top) {
        Duration effective = window == null ? Duration.ofDays(7)
                : window.isNegative() || window.isZero() ? Duration.ofDays(7)
                : window.compareTo(MAX_SUMMARY_WINDOW) > 0 ? MAX_SUMMARY_WINDOW : window;
        Instant since = clock.instant().minus(effective);
        int topN = Math.clamp(top, 0, 25);
        List<GroupSummary> groups = new ArrayList<>();
        for (Group group : Group.values()) {
            List<String> types = group.types().stream().map(Enum::name).toList();
            List<SecuritySignalStore.TypeSummary> byType = signals.summarise(types, since);
            long total = 0;
            long occurrences = 0;
            long open = 0;
            Instant last = null;
            for (SecuritySignalStore.TypeSummary s : byType) {
                total += s.signals();
                occurrences += s.occurrences();
                open += s.open();
                if (s.lastSeenAt() != null && (last == null || s.lastSeenAt().isAfter(last))) {
                    last = s.lastSeenAt();
                }
            }
            List<TopAccount> topAccounts = topN == 0 ? List.of() : signals.topSubjects(types, since, topN).stream()
                    .map(t -> new TopAccount(t.userId(), t.signals(), t.occurrences(), t.lastSeenAt()))
                    .toList();
            groups.add(new GroupSummary(group.name(), types, total, occurrences, open, last,
                    byType.stream().map(s -> new TypeCount(s.type(), s.signals(), s.occurrences(), s.accounts()))
                            .toList(),
                    topAccounts));
        }
        return new Summary(since, clock.instant(), groups);
    }

    private static List<String> parseTypes(List<String> raw) {
        if (raw == null || raw.isEmpty()) {
            return List.of();
        }
        List<String> out = new ArrayList<>();
        for (String entry : raw) {
            // A literal delimiter, split by hand: String.split compiles a regex (SecurityHygieneArchTest).
            for (String part : java.util.Arrays.asList(org.springframework.util.StringUtils
                    .delimitedListToStringArray(entry, ","))) {
                if (part.isBlank()) {
                    continue;
                }
                try {
                    out.add(SignalType.valueOf(part.strip().toUpperCase(Locale.ROOT)).name());
                } catch (IllegalArgumentException e) {
                    throw NexoraException.validation("type", "UNKNOWN",
                            "Unknown signal type. One of: " + Arrays.toString(SignalType.values()));
                }
            }
        }
        return out.stream().distinct().sorted().toList();
    }

    private static String parseStatus(String raw) {
        String status = raw.strip().toUpperCase(Locale.ROOT);
        if (!Set.of("OPEN", "ACKNOWLEDGED", "DISMISSED").contains(status)) {
            throw NexoraException.validation("status", "UNKNOWN", "Status is OPEN, ACKNOWLEDGED or DISMISSED.");
        }
        return status;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.strip();
    }

    private static SignalView toView(SecuritySignalStore.SignalRow row) {
        return new SignalView(row.id(), row.type(), row.subjectType(), row.subjectUserId(),
                Math.round(row.score() * 100.0) / 100.0, row.detector(), row.detail(), row.occurrences(),
                row.status(), row.triagedBy(), row.triagedAt(), row.triageNote(), row.firstSeenAt(),
                row.lastSeenAt());
    }

    // ------------------------------------------------------------------ types

    public record Query(List<String> types, String status, UUID subjectUserId, String detector, Instant since,
                        Double minScore) {
    }

    /**
     * @param subjectType   {@code USER} (see {@code subjectUserId}) or {@code KEY} (an address, device or login
     *                      identifier, never disclosed)
     * @param occurrences   how many observations this row aggregates
     */
    public record SignalView(UUID id, String type, String subjectType, UUID subjectUserId, double score,
                             String detector, Map<String, String> detail, int occurrences, String status,
                             UUID triagedBy, Instant triagedAt, String triageNote, Instant firstSeenAt,
                             Instant lastSeenAt) {
    }

    public record Summary(Instant windowStart, Instant generatedAt, List<GroupSummary> groups) {
    }

    public record GroupSummary(String group, List<String> types, long signals, long occurrences, long open,
                               Instant lastSeenAt, List<TypeCount> byType, List<TopAccount> topAccounts) {
    }

    public record TypeCount(String type, long signals, long occurrences, long accounts) {
    }

    public record TopAccount(UUID userId, long signals, long occurrences, Instant lastSeenAt) {
    }
}
