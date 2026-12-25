package com.nexora.users.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.users.infrastructure.DataRequestAdminStore;
import com.nexora.users.infrastructure.DataRequestRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Staff administration of export and deletion requests ({@code admin:data-request:execute}).
 *
 * <h2>No content, ever</h2>
 * The views carry the lifecycle — type, status, timestamps, whether an archive exists and until when — and never the
 * object key, the manifest hash or anything from inside an archive. Nothing here downloads an export.
 *
 * <h2>What is lawful</h2>
 * <ul>
 *   <li><b>Cancel</b>: an <em>export</em> that has not started. A <em>deletion</em> is refused: erasure is the account
 *       holder's right, and only they can withdraw it ({@code DELETE /api/v1/users/me/deletion}).</li>
 *   <li><b>Expedite</b>: a verified deletion still in its grace period — ends the grace period now, at the account
 *       holder's request. Exports are processed as soon as they are verified and cannot be expedited.</li>
 *   <li><b>Re-run</b>: a request that failed ({@code REJECTED}) or has stalled {@code IN_PROGRESS} for more than
 *       {@link #STALL_AFTER}. The person is still entitled to it, and the saga is idempotent.</li>
 * </ul>
 * Every action is audited in the same transaction with the stated reason.
 */
@Service
public class DataRequestAdminService {

    private static final Logger log = LoggerFactory.getLogger(DataRequestAdminService.class);

    static final Duration STALL_AFTER = Duration.ofMinutes(30);
    private static final String ENDPOINT = "admin.data-requests.list";

    private final DataRequestRepository requests;
    private final DataRequestAdminStore store;
    private final AuditRecorder audit;
    private final SignedCursor cursors;
    private final Clock clock;

    public DataRequestAdminService(DataRequestRepository requests, DataRequestAdminStore store, AuditRecorder audit,
                                   SignedCursor cursors, Clock clock) {
        this.requests = requests;
        this.store = store;
        this.audit = audit;
        this.cursors = cursors;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public Page<View> list(NexoraPrincipal viewer, String type, String status, UUID userId, String cursor, int limit) {
        String t = parse(type, "type", DataRequestEntity.RequestType.class);
        String s = parse(status, "status", DataRequestEntity.Status.class);
        int capped = Math.clamp(limit, 1, 100);
        String filter = SignedCursor.filterHash(t, s, userId);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), ENDPOINT, filter);
        List<UUID> ids = store.page(t, s, userId, decoded.map(Cursor::sortKeyAsInstant).orElse(null),
                decoded.map(Cursor::lastId).orElse(null), capped + 1);
        boolean more = ids.size() > capped;
        if (more) {
            ids = ids.subList(0, capped);
        }
        Map<UUID, DataRequestEntity> byId = new LinkedHashMap<>();
        requests.findAllById(ids).forEach(r -> byId.put(r.getId(), r));
        Instant now = clock.instant();
        List<View> out = new ArrayList<>();
        for (UUID id : ids) {
            DataRequestEntity r = byId.get(id);
            if (r != null) {
                out.add(view(r, now));
            }
        }
        String next = null;
        if (more && !out.isEmpty()) {
            View last = out.getLast();
            next = cursors.encode(Cursor.ofInstant(last.createdAt(), last.id(), viewer.userId(), ENDPOINT, filter,
                    now));
        }
        return Page.of(out, next);
    }

    @Transactional(readOnly = true)
    public View read(UUID id) {
        return view(require(id), clock.instant());
    }

    @Transactional
    public View cancel(NexoraPrincipal actor, UUID id, String reason) {
        // Share the worker claim lock so a stale queue read cannot revive a cancelled export.
        DataRequestEntity request = requireForUpdate(id);
        if (request.getRequestType() == DataRequestEntity.RequestType.DELETION) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "Only the account holder can withdraw a deletion request.");
        }
        if (!request.isCancellable()) {
            throw new NexoraException(ErrorCode.CONFLICT, "This request has already started or finished.");
        }
        String before = request.getStatus().name();
        request.cancel();
        requests.save(request);
        record(actor, request, "admin.data-request.cancelled", reason, before);
        return view(request, clock.instant());
    }

    @Transactional
    public View expedite(NexoraPrincipal actor, UUID id, String reason) {
        DataRequestEntity request = requireForUpdate(id);
        Instant now = clock.instant();
        if (request.getRequestType() != DataRequestEntity.RequestType.DELETION
                || request.getStatus() != DataRequestEntity.Status.VERIFIED
                || request.isGraceElapsed(now)) {
            throw new NexoraException(ErrorCode.CONFLICT,
                    "Only a verified deletion still in its grace period can be expedited.");
        }
        String before = request.getStatus().name();
        request.expedite(now);
        requests.save(request);
        record(actor, request, "admin.data-request.expedited", reason, before);
        log.warn("Deletion request {} for {} expedited by {}", id, request.getUserId(), actor.userId());
        return view(request, now);
    }

    @Transactional
    public View rerun(NexoraPrincipal actor, UUID id, String reason) {
        DataRequestEntity request = requireForUpdate(id);
        Instant now = clock.instant();
        if (!rerunnable(request, now)) {
            throw new NexoraException(ErrorCode.CONFLICT,
                    "Only a failed request, or one stalled in progress for more than %d minutes, can be re-run."
                            .formatted(STALL_AFTER.toMinutes()));
        }
        String before = request.getStatus().name();
        request.resetForRerun();
        try {
            requests.saveAndFlush(request);
        } catch (DataIntegrityViolationException failure) {
            if (!DataRequestRepository.isOpenDeletionConflict(failure)) {
                throw failure;
            }
            throw new NexoraException(ErrorCode.CONFLICT, "This account already has an open deletion request.");
        }
        record(actor, request, "admin.data-request.rerun", reason, before);
        return view(request, now);
    }

    static boolean rerunnable(DataRequestEntity request, Instant now) {
        return request.getStatus() == DataRequestEntity.Status.REJECTED
                || (request.getStatus() == DataRequestEntity.Status.IN_PROGRESS
                && request.getStartedAt() != null && request.getStartedAt().plus(STALL_AFTER).isBefore(now));
    }

    private void record(NexoraPrincipal actor, DataRequestEntity request, String action, String reason,
                        String before) {
        audit.record(AuditRecorder.Entry.write(actor, action, "DATA_REQUEST", request.getId(), request.getUserId(),
                reason, Map.of("status", before, "type", request.getRequestType().name()),
                Map.of("status", request.getStatus().name(), "type", request.getRequestType().name())));
    }

    private DataRequestEntity require(UUID id) {
        return requests.findById(id).orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
    }

    private DataRequestEntity requireForUpdate(UUID id) {
        return requests.findByIdForUpdate(id).orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
    }

    private static <E extends Enum<E>> String parse(String raw, String field, Class<E> type) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return Enum.valueOf(type, raw.strip().toUpperCase(Locale.ROOT)).name();
        } catch (IllegalArgumentException e) {
            throw NexoraException.validation(field, "UNKNOWN", "Unknown " + field + ".");
        }
    }

    private View view(DataRequestEntity r, Instant now) {
        boolean deletion = r.getRequestType() == DataRequestEntity.RequestType.DELETION;
        return new View(r.getId(), r.getUserId(), r.getRequestType().name(), r.getStatus().name(), r.getCreatedAt(),
                r.getGraceEndsAt(), r.getStartedAt(), r.getCompletedAt(), r.isExportDownloadable(now),
                r.getExportExpiresAt(), r.getFailureReason(),
                !deletion && r.isCancellable(),
                deletion && r.getStatus() == DataRequestEntity.Status.VERIFIED && !r.isGraceElapsed(now),
                rerunnable(r, now));
    }

    /**
     * @param exportAvailable whether an archive is currently downloadable by its owner (staff cannot download it)
     * @param canCancel / canExpedite / canRerun what the actions on this row would accept right now
     */
    public record View(UUID id, UUID userId, String type, String status, Instant createdAt, Instant graceEndsAt,
                       Instant startedAt, Instant completedAt, boolean exportAvailable, Instant exportExpiresAt,
                       String failureReason, boolean canCancel, boolean canExpedite, boolean canRerun) {
    }
}
