package com.nexora.moderation.domain;

import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.ModerationQueryStore;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Reading one queue without claiming, filtered on the server and cursor-paged.
 *
 * <h2>Filtered in the query, like everything else here</h2>
 * The console used to peek the top 50 and filter them in the browser, which meant "no severity-5 case" could be a
 * statement about the first 50 rows of a queue of 500. The filters ({@link QueueFilter}) are now predicates in
 * {@link ModerationQueryStore#queueCases}, next to the reviewer's wellbeing opt-outs, and the page continues with a
 * signed keyset cursor in claim order.
 *
 * <h2>What is audited</h2>
 * A plain peek is not — it shows the same queue metadata the queue list does, and the claim that follows is. A peek
 * filtered by the subject's <em>country</em> is: it is an answer about a personal attribute of each subject returned,
 * behind {@code users:pii:read:case}, and the audit row records the filter and how many cases it matched.
 */
@Service
public class QueueBrowseService {

    static final String ENDPOINT = "moderation.queue.peek";

    static final int DEFAULT_LIMIT = 20;
    static final int MAX_LIMIT = 50;

    private final CaseService caseService;
    private final CaseRepository cases;
    private final ModerationQueryStore store;
    private final SignedCursor cursors;
    private final AuditRecorder audit;
    private final Clock clock;

    public QueueBrowseService(CaseService caseService, CaseRepository cases, ModerationQueryStore store,
                              SignedCursor cursors, AuditRecorder audit, Clock clock) {
        this.caseService = caseService;
        this.cases = cases;
        this.store = store;
        this.cursors = cursors;
        this.audit = audit;
        this.clock = clock;
    }

    /**
     * One page of a queue in claim order.
     *
     * @throws com.nexora.platform.error.NexoraException {@code FORBIDDEN} for a queue the reviewer's roles do not
     *         admit; {@code INVALID_CURSOR} for a cursor issued to somebody else or for different filters
     */
    @Transactional
    public Page<CaseService.CaseSummary> peek(NexoraPrincipal viewer, String queueName, QueueFilter filter,
                                              String cursor, Integer limit) {
        caseService.requireQueueAccess(viewer, queueName);
        QueueFilter f = filter == null ? QueueFilter.NONE : filter;
        int capped = clamp(limit);

        Object[] parts = f.hashParts();
        Object[] hashed = new Object[parts.length + 2];
        hashed[0] = queueName;
        System.arraycopy(parts, 0, hashed, 1, parts.length);
        hashed[hashed.length - 1] = capped;
        String filterHash = SignedCursor.filterHash(hashed);

        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), ENDPOINT, filterHash);
        ModerationQueryStore.QueueKeyed after = decoded.map(QueueBrowseService::keyOf).orElse(null);

        List<ModerationQueryStore.QueueKeyed> rows = store.queueCases(queueName, viewer.userId(),
                caseService.excludedReasonsFor(viewer),
                new ModerationQueryStore.QueueCriteria(f.minSeverity(), f.reason(), f.targetType(), f.country(),
                        f.language(), f.overdueOnly(), f.escalatedOnly()),
                after, capped + 1);

        boolean more = rows.size() > capped;
        List<ModerationQueryStore.QueueKeyed> items = more ? rows.subList(0, capped) : rows;
        String next = null;
        if (more && !items.isEmpty()) {
            ModerationQueryStore.QueueKeyed last = items.getLast();
            next = cursors.encode(new Cursor(sortKeyOf(last), last.id(), viewer.userId(), ENDPOINT, filterHash,
                    clock.instant()));
        }

        if (f.country() != null) {
            Map<String, Object> audited = new LinkedHashMap<>();
            audited.put("queue", queueName);
            audited.putAll(f.asAuditMap());
            audited.put("page", decoded.isPresent() ? "next" : "first");
            audited.put("returned", items.size());
            audit.record(AuditRecorder.Entry.write(viewer, "moderation.queue.filtered_by_country", null, null,
                    null, null, Map.of(), audited));
        }

        return Page.of(summaries(items.stream().map(ModerationQueryStore.QueueKeyed::id).toList()), next);
    }

    /** The claim-order keys as a cursor sort key. Instants at full precision ({@link CursorKeys}). */
    static String sortKeyOf(ModerationQueryStore.QueueKeyed row) {
        return CursorKeys.join(row.escalationRank(), row.priorityScore(), row.slaDeadline().toString(),
                row.createdAt().toString());
    }

    static ModerationQueryStore.QueueKeyed keyOf(Cursor cursor) {
        String[] parts = CursorKeys.split(cursor.sortKey(), 4);
        return new ModerationQueryStore.QueueKeyed(cursor.lastId(), (int) CursorKeys.number(parts[0]),
                (int) CursorKeys.number(parts[1]), CursorKeys.instant(parts[2]), CursorKeys.instant(parts[3]));
    }

    static int clamp(Integer limit) {
        return limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
    }

    private List<CaseService.CaseSummary> summaries(List<UUID> ids) {
        if (ids.isEmpty()) {
            return List.of();
        }
        Map<UUID, CaseEntity> byId = new HashMap<>();
        cases.findAllById(ids).forEach(c -> byId.put(c.getId(), c));
        List<CaseService.CaseSummary> out = new ArrayList<>(ids.size());
        for (UUID id : ids) {
            CaseEntity c = byId.get(id);
            if (c != null) {
                out.add(caseService.summarise(c));
            }
        }
        return out;
    }
}
