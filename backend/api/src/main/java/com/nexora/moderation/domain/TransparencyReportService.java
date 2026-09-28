package com.nexora.moderation.domain;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.moderation.api.TransparencyStatistics;
import com.nexora.moderation.infrastructure.TransparencyReportStore;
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
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;

/**
 * Transparency reports: generated as a stored snapshot by trust &amp; safety, published by a second deliberate step,
 * and readable by anybody once published.
 *
 * <p>A snapshot, not a live query. A published report is a statement made on a date; recomputing it later would
 * give a different answer as appeals reverse decisions and erased accounts cascade their reports, and the public copy
 * must not drift. Generating again for the same period makes a new draft.
 *
 * <p>Only complete periods: the last day must be before today (UTC), because a report on a period still in progress
 * would be published as if final. At most 366 days, which covers a year and anything shorter.
 */
@Service
public class TransparencyReportService {

    private static final Logger log = LoggerFactory.getLogger(TransparencyReportService.class);

    static final String STAFF_ENDPOINT = "transparency.staff";
    static final String PUBLIC_ENDPOINT = "transparency.public";
    static final long MAX_PERIOD_DAYS = 366;

    private final TransparencyStatistics statistics;
    private final TransparencyReportStore store;
    private final AuditRecorder audit;
    private final SignedCursor cursors;
    private final ObjectMapper json;
    private final Clock clock;

    public TransparencyReportService(TransparencyStatistics statistics, TransparencyReportStore store,
                                     AuditRecorder audit, SignedCursor cursors, ObjectMapper json, Clock clock) {
        this.statistics = statistics;
        this.store = store;
        this.audit = audit;
        this.cursors = cursors;
        this.json = json;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ staff

    @Transactional
    public StaffView generate(NexoraPrincipal actor, LocalDate periodStart, LocalDate periodEnd) {
        Instant now = clock.instant().truncatedTo(ChronoUnit.MILLIS);
        validatePeriod(periodStart, periodEnd, LocalDate.ofInstant(now, ZoneOffset.UTC));

        TransparencyStatistics.Report report = statistics.compile(periodStart, periodEnd);
        UUID id = Uuid7.generate();
        store.insert(id, periodStart, periodEnd, report.suppressionThreshold(), serialise(report), actor.userId(), now);
        audit.record(AuditRecorder.Entry.write(actor, "moderation.transparency_report.generated",
                "TRANSPARENCY_REPORT", id, null, null, Map.of(),
                Map.of("periodStart", periodStart.toString(), "periodEnd", periodEnd.toString())));
        log.info("Transparency report {} generated for {}..{} by {}", id, periodStart, periodEnd, actor.userId());
        return staffView(require(id));
    }

    @Transactional(readOnly = true)
    public Page<StaffSummary> list(NexoraPrincipal viewer, String cursor, Integer limit) {
        return page(viewer.userId(), STAFF_ENDPOINT, cursor, limit, store::list, TransparencyReportStore.Row::createdAt,
                TransparencyReportService::staffSummary);
    }

    @Transactional(readOnly = true)
    public StaffView read(UUID id) {
        return staffView(require(id));
    }

    /** Publishes a draft. Idempotent: publishing a published report returns it unchanged. */
    @Transactional
    public StaffView publish(NexoraPrincipal actor, UUID id) {
        TransparencyReportStore.Row row = require(id);
        if (!row.isPublished()) {
            Instant now = clock.instant().truncatedTo(ChronoUnit.MILLIS);
            if (store.publish(id, actor.userId(), now)) {
                audit.record(AuditRecorder.Entry.write(actor, "moderation.transparency_report.published",
                        "TRANSPARENCY_REPORT", id, null, null, Map.of("status", "DRAFT"),
                        Map.of("status", "PUBLISHED")));
                log.info("Transparency report {} published by {}", id, actor.userId());
            }
        }
        return staffView(require(id));
    }

    // ------------------------------------------------------------------ public

    @Transactional(readOnly = true)
    public Page<PublicSummary> listPublished(String cursor, Integer limit) {
        return page(null, PUBLIC_ENDPOINT, cursor, limit, store::listPublished, TransparencyReportStore.Row::publishedAt,
                row -> new PublicSummary(row.id(), row.periodStart(), row.periodEnd(), row.publishedAt()));
    }

    /** A published report. A draft is a 404 here, the same as an id that does not exist. */
    @Transactional(readOnly = true)
    public PublicView readPublished(UUID id) {
        TransparencyReportStore.Row row = store.find(id)
                .filter(TransparencyReportStore.Row::isPublished)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        return new PublicView(row.id(), row.periodStart(), row.periodEnd(), row.publishedAt(),
                row.suppressionThreshold(), body(row));
    }

    // ------------------------------------------------------------------ internals

    static void validatePeriod(LocalDate start, LocalDate end, LocalDate today) {
        if (start == null || end == null) {
            throw NexoraException.validation("periodStart", "REQUIRED", "Choose the first and last day of the period.");
        }
        if (end.isBefore(start)) {
            throw NexoraException.validation("periodEnd", "BEFORE_START", "The period ends before it starts.");
        }
        if (!end.isBefore(today)) {
            throw NexoraException.validation("periodEnd", "NOT_COMPLETE",
                    "A report can only cover days that have finished (UTC).");
        }
        if (ChronoUnit.DAYS.between(start, end) > MAX_PERIOD_DAYS) {
            throw NexoraException.validation("periodEnd", "TOO_LONG", "A report covers at most a year.");
        }
    }

    @FunctionalInterface
    private interface Lister {
        List<TransparencyReportStore.Row> list(Instant cursorAt, UUID cursorId, int fetch);
    }

    private <T> Page<T> page(UUID principalId, String endpoint, String cursor, Integer limit, Lister lister,
                             Function<TransparencyReportStore.Row, Instant> sortKey,
                             Function<TransparencyReportStore.Row, T> mapper) {
        int capped = Math.clamp(limit == null ? 20 : limit, 1, 50);
        String filter = SignedCursor.filterHash();
        Optional<Cursor> decoded = cursors.decode(cursor, principalId, endpoint, filter);
        List<TransparencyReportStore.Row> rows = lister.list(decoded.map(Cursor::sortKeyAsInstant).orElse(null),
                decoded.map(Cursor::lastId).orElse(null), capped + 1);
        String next = null;
        if (rows.size() > capped) {
            rows = rows.subList(0, capped);
            TransparencyReportStore.Row last = rows.getLast();
            next = cursors.encode(Cursor.ofInstant(sortKey.apply(last), last.id(), principalId, endpoint, filter,
                    clock.instant()));
        }
        return Page.of(rows.stream().map(mapper).toList(), next);
    }

    private TransparencyReportStore.Row require(UUID id) {
        return store.find(id).orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
    }

    private String serialise(TransparencyStatistics.Report report) {
        try {
            return json.writeValueAsString(report);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Transparency report could not be serialised", e);
        }
    }

    private JsonNode body(TransparencyReportStore.Row row) {
        try {
            return json.readTree(row.bodyJson());
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Stored transparency report " + row.id() + " is not valid JSON", e);
        }
    }

    private StaffView staffView(TransparencyReportStore.Row row) {
        return new StaffView(row.id(), row.periodStart(), row.periodEnd(), row.status(), row.suppressionThreshold(),
                row.generatedBy(), row.createdAt(), row.publishedBy(), row.publishedAt(), body(row));
    }

    private static StaffSummary staffSummary(TransparencyReportStore.Row row) {
        return new StaffSummary(row.id(), row.periodStart(), row.periodEnd(), row.status(), row.createdAt(),
                row.publishedAt());
    }

    // ------------------------------------------------------------------ views

    /** @param body the stored report: cells are numbers, or {@code "<10"} when suppressed */
    public record StaffView(UUID id, LocalDate periodStart, LocalDate periodEnd, String status,
                            int suppressionThreshold, UUID generatedBy, Instant generatedAt, UUID publishedBy,
                            Instant publishedAt, JsonNode body) {
    }

    public record StaffSummary(UUID id, LocalDate periodStart, LocalDate periodEnd, String status,
                               Instant generatedAt, Instant publishedAt) {
    }

    /** Carries no staff identity. */
    public record PublicView(UUID id, LocalDate periodStart, LocalDate periodEnd, Instant publishedAt,
                             int suppressionThreshold, JsonNode body) {
    }

    public record PublicSummary(UUID id, LocalDate periodStart, LocalDate periodEnd, Instant publishedAt) {
    }
}
