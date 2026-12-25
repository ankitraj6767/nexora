package com.nexora.admin.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DeadLetterEvent;
import com.nexora.platform.event.DeadLetterEventRepository;
import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The operator work queue for events that were owed and abandoned.
 *
 * <h2>What this surface is for</h2>
 * Every entry is a side effect the platform committed to in a transaction that <b>succeeded</b> — a post was
 * created, a follow was recorded — and whose downstream consequence then failed five times and stopped being
 * retried. A notification that never arrived, a timeline that never received a post. From the user's side it
 * looks like the feature is broken; from every dashboard it looks like the platform is fine.
 *
 * <p>So this is not a log viewer. It is a list of things that need doing, and the only measure of it working is
 * that it returns to empty.
 *
 * <h2>Resolution does not replay</h2>
 * Deliberately. Replaying an event means running a handler again, and the handler is the thing that was
 * failing — a replay button on this screen would be pressed before the cause was fixed, fail again, and produce
 * a second dead letter. The recovery sequence is: read the entry, fix the handler, deploy, then replay
 * <em>from the outbox row</em> by resetting its attempt counter, which is a database operation an operator
 * performs deliberately under {@code RUNBOOKS.md} RB-15.
 *
 * <p>Resolving here records that a human dealt with it. That is a different claim from "the event was
 * delivered", and conflating the two would make the queue lie in the reassuring direction.
 */
@Service
public class DeadLetterQueueService {

    private static final Logger log = LoggerFactory.getLogger(DeadLetterQueueService.class);

    /**
     * Hard ceiling on a page.
     *
     * <p>Low, because a healthy value for the whole table is zero. Anybody who needs more than a hundred rows
     * at once is doing bulk analysis on an incident, which belongs in a database session rather than behind an
     * HTTP endpoint that has to stay responsive.
     */
    private static final int MAX_PAGE = 100;

    private static final String ENDPOINT = "admin.dead-letters.list";

    private final DeadLetterEventRepository deadLetters;
    private final Clock clock;
    private final com.nexora.admin.infrastructure.DeadLetterAdminStore adminStore;
    private final com.nexora.platform.security.audit.AuditRecorder audit;
    private final com.nexora.platform.pagination.SignedCursor cursors;
    private final com.fasterxml.jackson.databind.ObjectMapper json;

    public DeadLetterQueueService(DeadLetterEventRepository deadLetters, Clock clock,
                                  com.nexora.admin.infrastructure.DeadLetterAdminStore adminStore,
                                  com.nexora.platform.security.audit.AuditRecorder audit,
                                  com.nexora.platform.pagination.SignedCursor cursors,
                                  com.fasterxml.jackson.databind.ObjectMapper json) {
        this.deadLetters = deadLetters;
        this.clock = clock;
        this.adminStore = adminStore;
        this.audit = audit;
        this.cursors = cursors;
        this.json = json;
    }

    /**
     * Every entry, newest first, with a keyset cursor.
     *
     * @param status UNRESOLVED (default), RESOLVED or ALL
     */
    @Transactional(readOnly = true)
    public com.nexora.platform.pagination.Page<Entry> list(NexoraPrincipal viewer, String status, String eventType,
                                                           String consumerName, String cursor, int limit) {
        String normalised = status == null || status.isBlank() ? "UNRESOLVED"
                : status.strip().toUpperCase(java.util.Locale.ROOT);
        Boolean resolved = switch (normalised) {
            case "UNRESOLVED" -> Boolean.FALSE;
            case "RESOLVED" -> Boolean.TRUE;
            case "ALL" -> null;
            default -> throw NexoraException.validation("status", "UNKNOWN", "Status is UNRESOLVED, RESOLVED or ALL.");
        };
        int bounded = Math.clamp(limit, 1, MAX_PAGE);
        String type = blankToNull(eventType);
        String consumer = blankToNull(consumerName);
        String filter = com.nexora.platform.pagination.SignedCursor.filterHash(normalised, type, consumer);
        java.util.Optional<com.nexora.platform.pagination.Cursor> decoded =
                cursors.decode(cursor, viewer.userId(), ENDPOINT, filter);
        List<com.nexora.admin.infrastructure.DeadLetterAdminStore.Row> rows = adminStore.list(resolved, type, consumer,
                decoded.map(com.nexora.platform.pagination.Cursor::sortKeyAsInstant).orElse(null),
                decoded.map(com.nexora.platform.pagination.Cursor::lastId).orElse(null), bounded + 1);
        String next = null;
        if (rows.size() > bounded) {
            rows = rows.subList(0, bounded);
            var last = rows.getLast();
            next = cursors.encode(com.nexora.platform.pagination.Cursor.ofInstant(last.createdAt(), last.id(),
                    viewer.userId(), ENDPOINT, filter, clock.instant()));
        }
        return com.nexora.platform.pagination.Page.of(rows.stream().map(DeadLetterQueueService::toEntry).toList(),
                next);
    }

    /**
     * One entry with its payload and the state of the outbox row it came from.
     *
     * <p>The payload is included on this single read and nowhere else. Event payloads are held to identifiers and
     * immutable facts by {@code EventPayloadPiiTest}, and deciding whether a replay is safe needs them.
     */
    @Transactional(readOnly = true)
    public Detail read(UUID id) {
        DeadLetterEvent entry = deadLetters.findById(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        com.fasterxml.jackson.databind.JsonNode payload = null;
        try {
            String raw = adminStore.payload(id).orElse(null);
            payload = raw == null ? null : json.readTree(raw);
        } catch (com.fasterxml.jackson.core.JsonProcessingException unparseable) {
            payload = null;
        }
        var outbox = adminStore.outboxState(entry.getOriginalEventId());
        boolean replayable = !entry.isResolved() && outbox.isPresent() && outbox.get().publishedAt() == null;
        return new Detail(toEntry(entry), payload, outbox.isPresent(),
                outbox.map(o -> o.publishedAt() != null).orElse(false),
                outbox.map(com.nexora.admin.infrastructure.DeadLetterAdminStore.OutboxState::attempts).orElse(null),
                replayable);
    }

    /**
     * Replays an entry: resets its unpublished outbox row so every handler for the event runs again (they are
     * idempotent by contract), and resolves the entry as {@code REPLAYED}. If the replay fails again, the recorder
     * reopens this entry rather than staying silent.
     *
     * <p>Do this after the failing handler is fixed and deployed — see the class comment. {@code 409} when the entry
     * is already resolved or its outbox row is gone or published.
     */
    @Transactional
    public Entry replay(NexoraPrincipal operator, UUID id, String note) {
        // Match the drain worker's outbox -> ledger order. Read only the immutable event link before
        // taking the outbox lock; the first entity load must occur under the ledger lock.
        UUID originalEventId = adminStore.originalEventId(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        boolean outboxExists = adminStore.lockOutbox(originalEventId);
        DeadLetterEvent entry = deadLetters.findByIdForUpdate(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (entry.isResolved()) {
            throw new NexoraException(ErrorCode.CONFLICT, "This entry was already resolved.");
        }
        if (!outboxExists || !originalEventId.equals(entry.getOriginalEventId())
                || !adminStore.resetOutbox(originalEventId)) {
            throw new NexoraException(ErrorCode.CONFLICT,
                    "This event can't be replayed: its outbox row is gone or was already published.");
        }
        entry.resolve(operator.userId(), truncateNote("REPLAYED: " + note), clock.instant());
        audit.record(com.nexora.platform.security.audit.AuditRecorder.Entry.write(operator,
                "admin.dead-letter.replayed", "DEAD_LETTER", id, null, note,
                java.util.Map.of("resolved", false),
                java.util.Map.of("resolved", true, "outcome", "REPLAYED", "eventType", entry.getEventType(),
                        "consumer", entry.getConsumerName() == null ? "" : entry.getConsumerName())));
        log.warn("Dead letter {} ({}) replayed by {}", id, entry.getEventType(), operator.userId());
        return toEntry(entry);
    }

    /** Discards an entry: records that a person decided the event should not be delivered. */
    @Transactional
    public Entry discard(NexoraPrincipal operator, UUID id, String note) {
        DeadLetterEvent entry = deadLetters.findByIdForUpdate(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        try {
            entry.resolve(operator.userId(), truncateNote("DISCARDED: " + note), clock.instant());
        } catch (IllegalStateException alreadyResolved) {
            throw new NexoraException(ErrorCode.CONFLICT, "This entry was already resolved by somebody else.");
        }
        audit.record(com.nexora.platform.security.audit.AuditRecorder.Entry.write(operator,
                "admin.dead-letter.discarded", "DEAD_LETTER", id, null, note,
                java.util.Map.of("resolved", false),
                java.util.Map.of("resolved", true, "outcome", "DISCARDED", "eventType", entry.getEventType())));
        return toEntry(entry);
    }

    private static String truncateNote(String note) {
        return note.length() > 1000 ? note.substring(0, 1000) : note;
    }

    private static Entry toEntry(com.nexora.admin.infrastructure.DeadLetterAdminStore.Row row) {
        return new Entry(row.id(), row.originalEventId(), row.eventType(), row.aggregateType(), row.aggregateId(),
                row.consumerName(), row.error(), row.attempts(), row.createdAt(), row.resolvedAt(), row.resolvedBy(),
                row.resolutionNote());
    }

    /**
     * @param payload          the event payload (identifiers and facts only)
     * @param outboxRowExists  whether the original outbox row is still there
     * @param outboxPublished  whether it has since been published (then a replay would re-run succeeded handlers)
     * @param outboxAttempts   its attempt counter
     * @param replayable       unresolved, and the outbox row exists unpublished
     */
    public record Detail(Entry entry, com.fasterxml.jackson.databind.JsonNode payload, boolean outboxRowExists,
                         boolean outboxPublished, Integer outboxAttempts, boolean replayable) {
    }

    /**
     * The unresolved queue, oldest first.
     *
     * @param eventType    optional exact-match filter
     * @param consumerName optional exact-match filter; the question during an incident is "which handler"
     */
    @Transactional(readOnly = true)
    public Queue unresolved(String eventType, String consumerName, int limit) {
        int bounded = Math.clamp(limit, 1, MAX_PAGE);

        List<Entry> entries = deadLetters
                .findUnresolved(blankToNull(eventType), blankToNull(consumerName), Limit.of(bounded))
                .stream()
                .map(DeadLetterQueueService::toEntry)
                .toList();

        long total = deadLetters.countUnresolved();
        Instant oldest = deadLetters.oldestUnresolvedCreatedAt();

        List<Breakdown> breakdown = deadLetters.countUnresolvedByTypeAndConsumer().stream()
                .map(row -> new Breakdown(
                        (String) row[0],
                        (String) row[1],
                        ((Number) row[2]).longValue()))
                .toList();

        return new Queue(total, oldest, breakdown, entries,
                // Stated rather than implied. A client showing this queue should not offer a "retry" action,
                // and the only way it knows not to is being told.
                "Resolving an entry records that a person handled it. It does not re-deliver the event; "
                        + "replay is a deliberate operator step (RUNBOOKS.md RB-15).");
    }

    /**
     * Marks an entry handled.
     *
     * <p>A second resolution is a {@code 409} rather than an overwrite. Two responders closing the same entry
     * is the normal shape of an incident with several people in it, and silently replacing the first one's note
     * would destroy the only record of what was actually done about it.
     */
    @Transactional
    public Entry resolve(NexoraPrincipal operator, UUID id, String note) {
        DeadLetterEvent entry = deadLetters.findByIdForUpdate(id)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        try {
            entry.resolve(operator.userId(), note, clock.instant());
        } catch (IllegalStateException alreadyResolved) {
            throw new NexoraException(ErrorCode.CONFLICT,
                    "This entry was already resolved by somebody else.");
        }

        // Logged at info with the actor, because this is the record that the queue emptying was work rather
        // than decay. The audit row is written by the interceptor via audited = true on the route.
        log.info("Dead letter {} ({} / consumer {}) resolved by {}",
                id, entry.getEventType(), entry.getConsumerName(), operator.userId());

        return toEntry(entry);
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    private static Entry toEntry(DeadLetterEvent entry) {
        return new Entry(
                entry.getId(),
                entry.getOriginalEventId(),
                entry.getEventType(),
                entry.getAggregateType(),
                entry.getAggregateId(),
                entry.getConsumerName(),
                entry.getError(),
                entry.getAttempts(),
                entry.getCreatedAt(),
                entry.getResolvedAt(),
                entry.getResolvedBy(),
                entry.getResolutionNote());
    }

    /**
     * The queue and the two numbers that describe its health.
     *
     * @param unresolved      how many entries are waiting. Any non-zero value is worth acting on
     * @param oldestCreatedAt when the longest-waiting entry was recorded, which distinguishes a queue somebody
     *                        is working through from one nobody has opened
     * @param breakdown       grouped counts, so a single broken handler is visible without reading every row
     * @param note            what resolving does and does not do
     */
    public record Queue(long unresolved,
                        Instant oldestCreatedAt,
                        List<Breakdown> breakdown,
                        List<Entry> entries,
                        String note) {
    }

    public record Breakdown(String eventType, String consumerName, long count) {
    }

    /**
     * One abandoned event.
     *
     * <p>The payload is deliberately absent. It is the largest field, it is rarely what an operator needs — the
     * handler name and the error are — and shipping every payload to a browser makes a screen that is hard to
     * justify if a payload ever does contain something it should not. An operator who needs the payload has the
     * {@code originalEventId} and a database.
     *
     * @param consumerName null when the event failed before reaching any handler, which means the fault is at
     *                     the producer rather than in a consumer
     */
    public record Entry(UUID id,
                        UUID originalEventId,
                        String eventType,
                        String aggregateType,
                        UUID aggregateId,
                        String consumerName,
                        String error,
                        short attempts,
                        Instant createdAt,
                        Instant resolvedAt,
                        UUID resolvedBy,
                        String resolutionNote) {
    }
}
