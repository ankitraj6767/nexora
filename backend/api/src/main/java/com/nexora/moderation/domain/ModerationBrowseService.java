package com.nexora.moderation.domain;

import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.ModerationQueryStore;
import com.nexora.moderation.infrastructure.SafetyLabelRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.audit.AuditRecorder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;

/**
 * The staff console's read surfaces beyond the live queues: the report browser, the decision list, cases by
 * target, and a case-agnostic content lookup.
 *
 * <h2>Three rules every method here follows</h2>
 * <ul>
 *   <li><b>The reviewer's exclusions are in the predicate.</b> Specialist queues their roles do not admit and the
 *       categories they have opted out of are excluded in SQL ({@link ModerationQueryStore}), exactly as the claim
 *       query does. A list that showed an opted-out reviewer "12 child-safety reports" would defeat the opt-out
 *       with a count.</li>
 *   <li><b>Reporter identity never leaves the module.</b> {@code CaseService.detail} withholds it and so does the
 *       browser — not redacted, not selected. See {@link ReportView}.</li>
 *   <li><b>Every read is audited by itself, in its own transaction.</b> The routes are {@code audited = true}, and
 *       rather than leave the fallback row ("this endpoint was reached") each method records what was asked for —
 *       the filters, and for a content read the target and fields — through {@link AuditRecorder}. That is why
 *       these are read-write transactions: the audit insert is the one write.</li>
 * </ul>
 *
 * <h2>Keyset only</h2>
 * Each list is ordered {@code (created_at DESC, id DESC)} and paged by a signed cursor bound to the viewer, the
 * endpoint and the filter set, carrying the full-precision timestamp ({@link CursorKeys}). There is no offset.
 */
@Service
public class ModerationBrowseService {

    static final String REPORTS_ENDPOINT = "moderation.reports.list";
    static final String DECISIONS_ENDPOINT = "moderation.decisions.list";
    static final String CASES_ENDPOINT = "moderation.cases.list";

    private static final int DEFAULT_LIMIT = 50;
    private static final int MAX_LIMIT = 100;

    /** Open cases returned with a content snapshot. More than this is itself the finding. */
    private static final int CONTENT_OPEN_CASES = 25;

    private static final Set<String> CASE_STATUSES = Set.of("OPEN", "IN_REVIEW", "DECIDED", "CLOSED", "REOPENED");
    private static final Set<String> TARGET_TYPES = Set.of(
            "POST", "COMMENT", "MESSAGE", "STORY", "SHORT_VIDEO", "PROFILE", "COMMUNITY", "PAGE");

    private final ModerationQueryStore store;
    private final CaseRepository cases;
    private final CaseService caseService;
    private final SafetyLabelRepository labels;
    private final StaffTargetResolver targets;
    private final AuditRecorder audit;
    private final SignedCursor cursors;
    private final Clock clock;

    public ModerationBrowseService(ModerationQueryStore store,
                                   CaseRepository cases,
                                   CaseService caseService,
                                   SafetyLabelRepository labels,
                                   StaffTargetResolver targets,
                                   AuditRecorder audit,
                                   SignedCursor cursors,
                                   Clock clock) {
        this.store = store;
        this.cases = cases;
        this.caseService = caseService;
        this.labels = labels;
        this.targets = targets;
        this.audit = audit;
        this.cursors = cursors;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ reports

    /**
     * Reports newest first.
     *
     * @param status {@code WITHDRAWN}, or a case status ({@code OPEN}, {@code IN_REVIEW}, {@code DECIDED},
     *               {@code CLOSED}, {@code REOPENED}) meaning a live report whose case is in that state
     */
    @Transactional
    public Page<ReportView> reports(NexoraPrincipal viewer, String status, String reason, String targetType,
                                    String cursor, Integer limit) {
        return reports(viewer, status, reason, targetType, null, cursor, limit);
    }

    /**
     * Reports newest first, optionally only those against one account ({@code subjectUserId}: the report's
     * {@code target_user_id}, whatever the target type). The account screen's "reports against this user" panel.
     * Still metadata only: who reported is withheld here exactly as on the unfiltered list.
     */
    @Transactional
    public Page<ReportView> reports(NexoraPrincipal viewer, String status, String reason, String targetType,
                                    UUID subjectUserId, String cursor, Integer limit) {
        String s = upper(status);
        Boolean withdrawn = null;
        String caseStatus = null;
        if (s != null) {
            if ("WITHDRAWN".equals(s)) {
                withdrawn = true;
            } else if (CASE_STATUSES.contains(s)) {
                withdrawn = false;
                caseStatus = s;
            } else {
                throw NexoraException.validation("status", "UNKNOWN",
                        "Use WITHDRAWN or a case status: OPEN, IN_REVIEW, DECIDED, CLOSED, REOPENED.");
            }
        }
        String r = reason(reason);
        String t = listTargetType(targetType);
        int capped = clamp(limit);

        // The subject joins the hash only when set, so a cursor issued before the filter existed still decodes.
        String filter = subjectUserId == null
                ? SignedCursor.filterHash(s, r, t, capped)
                : SignedCursor.filterHash(s, r, t, subjectUserId, capped);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), REPORTS_ENDPOINT, filter);
        List<ModerationQueryStore.ReportRow> rows = store.reports(
                CaseService.queuesDeniedTo(viewer), caseService.excludedReasonsFor(viewer),
                new ModerationQueryStore.ReportFilter(withdrawn, caseStatus, r, t, subjectUserId),
                decoded.map(ModerationBrowseService::cursorAt).orElse(null),
                decoded.map(Cursor::lastId).orElse(null), capped + 1);

        Page<ModerationQueryStore.ReportRow> page = page(viewer, rows, capped, REPORTS_ENDPOINT, filter,
                ModerationQueryStore.ReportRow::createdAt, ModerationQueryStore.ReportRow::id);

        recordListRead(viewer, "moderation.reports.listed", filters(
                "status", s, "reason", r, "targetType", t, "subjectUserId", subjectUserId,
                "page", decoded.isPresent() ? "next" : "first"), page.size());
        return page.map(ModerationBrowseService::reportView);
    }

    // ------------------------------------------------------------------ decisions

    /**
     * Decisions newest first.
     *
     * <h2>Who decided is audit-log information</h2>
     * {@code RolePermissionsTest.aModeratorCannotSearchTheAuditTrailThatRecordsThem} states the separation: the
     * people whose work a record describes should not be able to search it by colleague. The decision list would
     * reopen that door through {@code actorId} and {@code decidedBy}, so both are gated on
     * {@code audit:log:search}: without it, {@code actorId} may only be the caller themselves, and
     * {@code decidedBy} is returned only on the caller's own decisions ({@code decidedByYou} is always present).
     */
    @Transactional
    public Page<DecisionView> decisions(NexoraPrincipal viewer, String action, UUID actorId, UUID subjectUserId,
                                        Instant since, Instant until, String cursor, Integer limit) {
        boolean canSeeDeciders = viewer.hasPermission(Permission.AUDIT_LOG_SEARCH);
        if (actorId != null && !actorId.equals(viewer.userId()) && !canSeeDeciders) {
            throw new NexoraException(ErrorCode.FORBIDDEN,
                    "Filtering by another reviewer needs audit:log:search. You can filter by your own id.");
        }
        String a = action(action);
        if (since != null && until != null && !until.isAfter(since)) {
            throw NexoraException.validation("until", "BEFORE_SINCE", "until must be after since.");
        }
        int capped = clamp(limit);

        String filter = SignedCursor.filterHash(a, actorId, subjectUserId, since, until, capped);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), DECISIONS_ENDPOINT, filter);
        List<ModerationQueryStore.DecisionRow> rows = store.decisions(
                CaseService.queuesDeniedTo(viewer), caseService.excludedReasonsFor(viewer),
                new ModerationQueryStore.DecisionFilter(null, subjectUserId, actorId, a, since, until),
                decoded.map(ModerationBrowseService::cursorAt).orElse(null),
                decoded.map(Cursor::lastId).orElse(null), capped + 1);

        Page<ModerationQueryStore.DecisionRow> page = page(viewer, rows, capped, DECISIONS_ENDPOINT, filter,
                ModerationQueryStore.DecisionRow::createdAt, ModerationQueryStore.DecisionRow::id);

        recordListRead(viewer, "moderation.decisions.listed", filters(
                "action", a, "actorId", actorId, "subjectUserId", subjectUserId, "since", since, "until", until,
                "page", decoded.isPresent() ? "next" : "first"), page.size());
        return page.map(row -> decisionView(row, viewer, canSeeDeciders));
    }

    // ------------------------------------------------------------------ cases

    /**
     * Cases newest first, typically "every case about this piece of content".
     *
     * <p>Projected through {@link CaseService#summarise}, so a case looks identical here and in a queue.
     */
    @Transactional
    public Page<CaseService.CaseSummary> cases(NexoraPrincipal viewer, String targetType, UUID targetId,
                                               String status, String reason, UUID subjectUserId, String cursor,
                                               Integer limit) {
        String t = listTargetType(targetType);
        if (targetId != null && t == null) {
            throw NexoraException.validation("targetType", "REQUIRED", "targetId needs a targetType.");
        }
        String s = upper(status);
        if (s != null && !CASE_STATUSES.contains(s)) {
            throw NexoraException.validation("status", "UNKNOWN",
                    "Use OPEN, IN_REVIEW, DECIDED, CLOSED or REOPENED.");
        }
        String r = reason(reason);
        int capped = clamp(limit);

        String filter = SignedCursor.filterHash(t, targetId, s, r, subjectUserId, capped);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), CASES_ENDPOINT, filter);
        List<ModerationQueryStore.Keyed> keyed = store.cases(
                CaseService.queuesDeniedTo(viewer), caseService.excludedReasonsFor(viewer),
                new ModerationQueryStore.CaseFilter(s == null ? null : List.of(s), r, subjectUserId, null, t,
                        targetId, null, null),
                decoded.map(ModerationBrowseService::cursorAt).orElse(null),
                decoded.map(Cursor::lastId).orElse(null), capped + 1);

        Page<ModerationQueryStore.Keyed> page = page(viewer, keyed, capped, CASES_ENDPOINT, filter,
                ModerationQueryStore.Keyed::at, ModerationQueryStore.Keyed::id);

        recordListRead(viewer, "moderation.cases.listed", filters(
                "targetType", t, "targetId", targetId, "status", s, "reason", r, "subjectUserId", subjectUserId,
                "page", decoded.isPresent() ? "next" : "first"), page.size());
        return new Page<>(summaries(page.items().stream().map(ModerationQueryStore.Keyed::id).toList()),
                page.nextCursor(), null);
    }

    // ------------------------------------------------------------------ content

    /**
     * A case-agnostic staff snapshot of one piece of content or one account, with its current safety label and the
     * open cases about it.
     *
     * <p>Audited with the target, its owner, the fields shown and the caller's justification, in this transaction —
     * so an audit failure means the content is not returned. Messages never resolve: see
     * {@link StaffTargetResolver}.
     *
     * @throws NexoraException {@code FORBIDDEN} for a message or a type the caller lacks the staff read for,
     *         {@code NOT_FOUND} when nothing exists at that id
     */
    @Transactional
    public ContentSnapshot content(NexoraPrincipal viewer, String rawType, UUID targetId, String justification) {
        String type = StaffTargetResolver.normaliseLookupType(rawType);
        StaffTargetResolver.requireTypePermission(viewer, type);

        StaffTargetResolver.Resolved resolved = targets.resolve(type, targetId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        StaffTargetResolver.Details details = Optional.ofNullable(targets.describe(viewer, resolved))
                .orElse(StaffTargetResolver.Details.NONE);
        List<String> fieldsAccessed = new ArrayList<>(resolved.fieldsAccessed());
        fieldsAccessed.addAll(details.fieldsAccessed());

        List<LabelView> active = labels.findActive(type, targetId).stream()
                .map(label -> new LabelView(label.getId(), label.getLabelType().name(), label.getReason(),
                        label.getCaseId(), label.getAppliedAt()))
                .toList();

        List<UUID> openIds = store.cases(
                        CaseService.queuesDeniedTo(viewer), caseService.excludedReasonsFor(viewer),
                        ModerationQueryStore.CaseFilter.forTarget(type, targetId,
                                ModerationQueryStore.OPEN_STATUSES),
                        null, null, CONTENT_OPEN_CASES)
                .stream().map(ModerationQueryStore.Keyed::id).toList();

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("labels", active.stream().map(LabelView::labelType).toList());
        after.put("openCases", openIds.size());
        after.put("media", details.media().size());
        if (details.mediaWithheld()) {
            after.put("mediaWithheld", true);
        }
        audit.record(new AuditRecorder.Entry(viewer, "moderation.content.read", type, targetId,
                resolved.ownerId(), justification, Map.of(), after, List.copyOf(fieldsAccessed)));

        return new ContentSnapshot(type, targetId, resolved.ownerId(), resolved.content(), active,
                summaries(openIds), clock.instant(), details.context(), details.media(), details.mediaWithheld());
    }

    // ------------------------------------------------------------------ internals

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

    private <T> Page<T> page(NexoraPrincipal viewer, List<T> rows, int capped, String endpoint, String filter,
                             Function<T, Instant> at, Function<T, UUID> id) {
        boolean more = rows.size() > capped;
        List<T> items = more ? rows.subList(0, capped) : rows;
        String next = null;
        if (more && !items.isEmpty()) {
            T last = items.getLast();
            next = cursors.encode(new Cursor(CursorKeys.join(at.apply(last).toString()), id.apply(last),
                    viewer.userId(), endpoint, filter, clock.instant()));
        }
        return Page.of(items, next);
    }

    private void recordListRead(NexoraPrincipal viewer, String action, Map<String, Object> filters, int returned) {
        Map<String, Object> after = new LinkedHashMap<>(filters);
        after.put("returned", returned);
        audit.record(AuditRecorder.Entry.write(viewer, action, null, null, null, null, Map.of(), after));
    }

    /** Non-null filter values only, in order. Nulls are dropped so the audit row shows what was actually asked. */
    private static Map<String, Object> filters(Object... pairs) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (int i = 0; i + 1 < pairs.length; i += 2) {
            if (pairs[i + 1] != null) {
                out.put((String) pairs[i], pairs[i + 1].toString());
            }
        }
        return out;
    }

    private static Instant cursorAt(Cursor cursor) {
        return CursorKeys.instant(CursorKeys.split(cursor.sortKey(), 1)[0]);
    }

    private static int clamp(Integer limit) {
        return limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
    }

    private static String upper(String value) {
        return value == null || value.isBlank() ? null : value.strip().toUpperCase(Locale.ROOT);
    }

    private static String reason(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        return ReportReason.parse(raw)
                .map(Enum::name)
                .orElseThrow(() -> NexoraException.validation("reason", "UNKNOWN", "Unknown report reason."));
    }

    private static String action(String raw) {
        String a = upper(raw);
        if (a == null) {
            return null;
        }
        try {
            return DecisionEntity.Action.valueOf(a).name();
        } catch (IllegalArgumentException e) {
            throw NexoraException.validation("action", "UNKNOWN", "Unknown decision action.");
        }
    }

    /** A list filter's target type. {@code USER} is {@code PROFILE}, as stored. Messages may be listed, not read. */
    private static String listTargetType(String raw) {
        String t = upper(raw);
        if (t == null) {
            return null;
        }
        if ("USER".equals(t)) {
            t = "PROFILE";
        }
        if (!TARGET_TYPES.contains(t)) {
            throw NexoraException.validation("targetType", "UNKNOWN", "Unknown target type.");
        }
        return t;
    }

    private static ReportView reportView(ModerationQueryStore.ReportRow row) {
        boolean withdrawn = row.withdrawnAt() != null;
        return new ReportView(row.id(), row.reason(), row.targetType(), row.targetId(), row.targetUserId(),
                row.caseId(), withdrawn ? "WITHDRAWN" : row.caseStatus(), row.caseStatus(), withdrawn,
                row.withdrawnAt(), row.createdAt());
    }

    private static DecisionView decisionView(ModerationQueryStore.DecisionRow row, NexoraPrincipal viewer,
                                             boolean canSeeDeciders) {
        boolean mine = viewer.userId().equals(row.decidedBy());
        DecisionEntity.Action action = DecisionEntity.Action.valueOf(row.action());
        return new DecisionView(
                row.id(),
                row.caseId(),
                row.action(),
                row.caseReason(),
                row.policyRule(),
                row.policyVersion(),
                row.subjectUserId(),
                canSeeDeciders || mine ? row.decidedBy() : null,
                mine,
                row.createdAt(),
                row.reversedAt() != null,
                row.reversedAt(),
                action.requiresSeniorApproval()
                        || (action == DecisionEntity.Action.COMMUNITY_QUARANTINE
                            && Short.valueOf((short) 1).equals(row.communityEnforcementVersion())),
                row.confirmedAt() != null,
                action == DecisionEntity.Action.COMMUNITY_QUARANTINE
                        && !Short.valueOf((short) 1).equals(row.communityEnforcementVersion()),
                row.appealId() == null ? null
                        : new AppealState(row.appealId(), row.appealStatus(), row.appealOutcome()));
    }

    // ------------------------------------------------------------------ types

    /**
     * One report, as staff browse them.
     *
     * <p>No reporter id and no reporter text. Knowing who reported changes nothing about whether content breaks a
     * rule and is the piece of information most dangerous to leak ({@code CaseService.detail}); the words are on the
     * case, behind the case read, where the reviewer deciding it needs them.
     *
     * @param subjectUserId the account the reported content belongs to, when there is one
     * @param status        {@code WITHDRAWN}, otherwise the linked case's status
     * @param caseStatus    the linked case's status, always
     */
    public record ReportView(UUID reportId, String reason, String targetType, UUID targetId, UUID subjectUserId,
                             UUID caseId, String status, String caseStatus, boolean withdrawn, Instant withdrawnAt,
                             Instant createdAt) {
    }

    /**
     * One decision.
     *
     * @param decidedBy            the deciding reviewer. Null unless the caller holds {@code audit:log:search} or
     *                             it is their own decision — see {@link #decisions}
     * @param requiresConfirmation a severe action that has no effect until a second approver confirms it
     * @param appeal               the appeal against this decision, or null when none was filed
     */
    public record DecisionView(UUID decisionId, UUID caseId, String action, String caseReason, String policyRule,
                               int policyVersion, UUID subjectUserId, UUID decidedBy, boolean decidedByYou,
                               Instant createdAt, boolean reversed, Instant reversedAt,
                               boolean requiresConfirmation, boolean confirmed,
                               boolean legacyUnsupportedQuarantine, AppealState appeal) {
    }

    public record AppealState(UUID appealId, String status, String outcome) {
    }

    /** An active safety label. At most one per target, by {@code moderation_safety_label_active_unique}. */
    public record LabelView(UUID labelId, String labelType, String reason, UUID caseId, Instant appliedAt) {
    }

    /**
     * @param ownerId   the account behind the target
     * @param content   the type-specific snapshot ({@code PostCaseSnapshots.Snapshot}, {@code CommentCaseSnapshots
     *                  .Snapshot}, {@code StoryCaseSnapshots.Snapshot}, {@code PageAccess.Summary},
     *                  {@code CommunityAccess.Summary} or {@link StaffTargetResolver.AccountFacts})
     * @param openCases     open cases about this target that the caller's queues and opt-outs admit
     * @param context       the parent post and comment and thread depth of a comment, or a repost's original
     *                      ({@link StaffTargetResolver.ContentContext})
     * @param media         the target's own media, rendered with short-lived signed URLs, in author order
     * @param mediaWithheld the target has media and the caller lacks {@code media:asset:read:case}
     */
    public record ContentSnapshot(String targetType, UUID targetId, UUID ownerId, Object content,
                                  List<LabelView> labels, List<CaseService.CaseSummary> openCases, Instant readAt,
                                  StaffTargetResolver.ContentContext context,
                                  List<com.nexora.media.api.MediaView> media, boolean mediaWithheld) {
        @Override
        public String toString() {
            return "ContentSnapshot[%s/%s]".formatted(targetType, targetId);
        }
    }
}
