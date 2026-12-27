package com.nexora.moderation.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.moderation.infrastructure.ModerationQueryStore;
import com.nexora.moderation.infrastructure.ReportRepository;
import com.nexora.moderation.infrastructure.StrikeRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * The reviewer's side of a case: reading a queue, claiming, releasing, escalating.
 *
 * <h2>Claiming is a lock with a token, not a flag</h2>
 * {@link #claimNext} takes the row with {@code FOR UPDATE SKIP LOCKED} and mints a token the reviewer must
 * present with their decision. Two properties fall out, and the design needs both:
 *
 * <ul>
 *   <li>Two moderators cannot hold the same case. The skip means the second gets the <em>next</em> case rather
 *       than blocking and then receiving the one already being worked.</li>
 *   <li>A reviewer whose lock expired cannot decide from a stale read. Their page loaded twenty minutes ago;
 *       somebody else may already have decided. With a boolean flag their submission would silently
 *       overwrite; with a token it is a {@code 409} telling them to reload.</li>
 * </ul>
 *
 * <h2>Wellbeing opt-outs are applied in the SQL predicate</h2>
 * A reviewer who has opted out of a category never <em>sees</em> a case in it — not a redacted title, not a
 * count. Filtering after the fetch would mean the row was read, possibly logged, and then dropped, which
 * defeats the purpose of the opt-out for anybody watching a log or a metric.
 *
 * <h2>The review-rate ceiling exists for the reviewer</h2>
 * {@link #claimNext} refuses past a per-queue hourly ceiling. This is not throughput management: sustained
 * high-volume review of graphic content causes real harm, and a queue that will always hand over another case
 * is a queue that lets somebody keep going past the point where they should stop.
 */
@Service
public class CaseService {

    private static final Logger log = LoggerFactory.getLogger(CaseService.class);

    /** Window the review-rate ceiling is measured over. */
    private static final Duration RATE_WINDOW = Duration.ofHours(1);

    /**
     * Per-hour decision ceilings, by queue.
     *
     * <p>Mirrors {@code moderation_queue.review_rate_ceiling_per_hour} from the seed. Held here rather than
     * read from the table because the queue row is configuration and this is a control on staff wellbeing — the
     * same reasoning as {@code ReportReason.isImmediateEscalation}: something that protects a person should not
     * be adjustable by an insert.
     */
    private static int ceilingFor(String queueName) {
        return switch (queueName) {
            case "SEV_CRITICAL" -> 10;
            case "MINOR_SAFETY" -> 15;
            case "APPEALS" -> 25;
            case "SEV_HIGH" -> 30;
            case "IP_LEGAL", "ACCOUNT_SECURITY", "QUALITY_SAMPLE" -> 40;
            case "LEGAL_ORDERS" -> 20;
            case "SEV_STANDARD", "COMMUNITY_ESCALATION" -> 60;
            default -> 150;
        };
    }

    private final CaseRepository cases;
    private final ReportRepository reports;
    private final DecisionRepository decisions;
    private final StrikeRepository strikes;
    private final WellbeingOptOutRepositoryPort optOuts;
    private final AccountDirectory accounts;
    private final ModerationQueryStore store;
    private final AuditRecorder audit;
    private final Clock clock;

    public CaseService(CaseRepository cases,
                       ReportRepository reports,
                       DecisionRepository decisions,
                       StrikeRepository strikes,
                       WellbeingOptOutRepositoryPort optOuts,
                       AccountDirectory accounts,
                       ModerationQueryStore store,
                       AuditRecorder audit,
                       Clock clock) {
        this.cases = cases;
        this.reports = reports;
        this.decisions = decisions;
        this.strikes = strikes;
        this.optOuts = optOuts;
        this.accounts = accounts;
        this.store = store;
        this.audit = audit;
        this.clock = clock;
    }

    /** Visible queue depths and overdue counts for this reviewer, under the same scope as peek and claim. */
    @Transactional(readOnly = true)
    public List<QueueSummary> queueSummaries(NexoraPrincipal reviewer) {
        if (reviewer == null || reviewer.isAnonymous()
                || reviewer.roles().stream().noneMatch(allowedRolesFor("SEV_STANDARD")::contains)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        Instant now = clock.instant();
        return cases.queueDepths(now, reviewer.userId(), excludedReasonsFor(reviewer),
                        queuesDeniedTo(reviewer)).stream()
                .map(depth -> new QueueSummary(
                        depth.getQueueName(),
                        depth.getDepth(),
                        depth.getOverdue(),
                        ceilingFor(depth.getQueueName())))
                .toList();
    }

    /**
     * Reads a queue without claiming anything.
     *
     * <p>Separate from claiming because looking and taking are different actions. A combined "peek then claim"
     * either locks rows for anybody who glances at the queue, or hands out an id that somebody else has taken
     * by the time it is used.
     */
    @Transactional(readOnly = true)
    public List<CaseSummary> peek(NexoraPrincipal reviewer, String queueName, int limit) {
        requireQueueAccess(reviewer, queueName);
        Set<String> excluded = excludedReasonsFor(reviewer);

        return cases.peekQueue(queueName, reviewer.userId(), excluded, Limit.of(Math.max(1, Math.min(limit, 50)))).stream()
                .map(this::summarise)
                .toList();
    }

    /**
     * Claims the next case in a queue.
     *
     * @return empty when the queue holds nothing this reviewer may take
     * @throws NexoraException {@code FORBIDDEN} when the reviewer's role is below the queue's minimum,
     *         {@code REVIEW_RATE_EXCEEDED} when they have reviewed too much in the last hour
     */
    @Transactional
    public Optional<ClaimedCase> claimNext(NexoraPrincipal reviewer, String queueName) {
        requireQueueAccess(reviewer, queueName);

        Instant now = clock.instant();
        long recentDecisions = decisions.countByReviewerSince(
                reviewer.userId(), now.minus(RATE_WINDOW));
        int ceiling = ceilingFor(queueName);
        if (recentDecisions >= ceiling) {
            log.info("Reviewer {} has made {} decision(s) in the last hour against a ceiling of {} for {}",
                    reviewer.userId(), recentDecisions, ceiling, queueName);
            throw new NexoraException(ErrorCode.REVIEW_RATE_EXCEEDED,
                    "You've reviewed a lot in the last hour. Take a break — the queue will still be here.");
        }

        // Serialize new claims with this reviewer's own wellbeing mutation. An opt-out which
        // committed first cannot lose to a claim that read a stale exclusion set.
        optOuts.lockReviewer(reviewer.userId());
        Set<String> excluded = excludedReasonsFor(reviewer);
        List<CaseEntity> claimed = cases.claimNext(queueName, reviewer.userId(), excluded, Limit.of(1));
        if (claimed.isEmpty()) {
            return Optional.empty();
        }

        CaseEntity moderationCase = claimed.get(0);
        UUID lockToken = moderationCase.claim(reviewer.userId(), now);
        cases.save(moderationCase);

        log.info("Case {} claimed by {} from {} (sev={}, score={}, reporters={})",
                moderationCase.getId(), reviewer.userId(), queueName,
                moderationCase.getSeverity(), moderationCase.getPriorityScore(),
                moderationCase.getDistinctReporters());

        return Optional.of(new ClaimedCase(
                detail(moderationCase, reviewer),
                lockToken,
                moderationCase.getLockExpiresAt()));
    }

    /** Reads the current authorized evidence without claiming or renewing a case. */
    @Transactional
    public CaseDetail read(NexoraPrincipal reviewer, UUID caseId) {
        return detail(readable(reviewer, caseId), reviewer);
    }

    /**
     * The direct evidence gate for detail, notes and case-bound message context. The current reviewer
     * must not be the subject, any reporter (including withdrawn), or a different reviewer’s assignee.
     * Independent unassigned/decided-case collaboration remains available.
     *
     * <p>Call in a primary transaction: reviewer preference advisory lock first, then a shared case
     * row lock. This matches claim/decision lock order and prevents a concurrent claim or secondary
     * report attachment from changing the scope while the evidence is projected. It does not create
     * or renew a persisted claim.
     *
     * @throws NexoraException {@code CASE_NOT_FOUND} for absent cases, participants, other assignments
     *         or opted-out categories; {@code FORBIDDEN} for a queue the reviewer’s roles do not admit
     */
    CaseEntity readable(NexoraPrincipal reviewer, UUID caseId) {
        optOuts.lockReviewer(reviewer.userId());
        CaseEntity moderationCase = cases.findByIdForReadScope(caseId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.CASE_NOT_FOUND));
        if (reviewer.userId().equals(moderationCase.getSubjectUserId())
                || (moderationCase.getAssigneeId() != null
                    && !reviewer.userId().equals(moderationCase.getAssigneeId()))
                || cases.hasReporterConflict(caseId, reviewer.userId())) {
            throw NexoraException.notFound(ErrorCode.CASE_NOT_FOUND);
        }
        requireQueueAccess(reviewer, moderationCase.getQueueName());

        // A reviewer who has opted out of this category must not reach it by id either. The queue predicate
        // is not the only way in, and an opt-out that only applied to the queue would be defeated by a link.
        Set<String> excluded = excludedReasonsFor(reviewer);
        if (excluded.contains(moderationCase.getReason().name())
                || (excluded.size() > 1 && cases.hasOptedOutReport(caseId, excluded))) {
            throw NexoraException.notFound(ErrorCode.CASE_NOT_FOUND);
        }
        return moderationCase;
    }

    /**
     * Releases a claim, returning the case to its queue.
     *
     * <p>Requires the reviewer to be the assignee but <b>not</b> the lock token. Releasing is the safe
     * direction: the worst outcome of an unnecessary release is that somebody else picks the case up, whereas
     * requiring a token would mean a reviewer with a stale page could not put a case back and it would sit
     * locked until the reaper ran.
     */
    @Transactional
    public void release(NexoraPrincipal reviewer, UUID caseId) {
        CaseEntity moderationCase = requireAssigned(reviewer, caseId);
        moderationCase.release();
        cases.save(moderationCase);
        log.info("Case {} released by {}", caseId, reviewer.userId());
    }

    /**
     * Escalates a case to a more senior queue.
     *
     * <p>Returns it to the queue rather than keeping it assigned. The point of escalating is to get different
     * eyes on it, and leaving it claimed by the person who escalated would mean it never reaches them.
     *
     * <p>Every escalation leaves an {@code ESCALATION} note on the case ({@code moderation_case_note}, append-only
     * since V1066) with the queue it left and the queue it went to, so the next reviewer reads why it reached them
     * in the case's notes panel and the "escalated" queue filter ({@link ModerationQueryStore#escalatedByReviewer})
     * finds it. The body is the reviewer's note; an escalation without one records a plain statement of the move,
     * because the column is {@code NOT NULL} with a non-blank CHECK and a missing note is still an escalation.
     * Audited with the note's length, not its text, as {@link CaseNoteService#add} is.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} on {@code note} past {@link CaseNoteService#BODY_MAX}
     */
    @Transactional
    public void escalate(NexoraPrincipal reviewer, UUID caseId, String note) {
        String written = note == null ? "" : note.strip();
        if (written.length() > CaseNoteService.BODY_MAX) {
            throw NexoraException.validation("note", "TOO_LONG",
                    "An escalation note can be at most " + CaseNoteService.BODY_MAX + " characters.");
        }
        CaseEntity moderationCase = requireAssigned(reviewer, caseId);
        // Escalation changes routing and writes an audit note, unlike a safe return to the queue.
        // Only a reviewer with the current live claim may make that change.
        if (!moderationCase.holdsLock(moderationCase.getLockToken(), reviewer.userId(), clock.instant())) {
            throw NexoraException.conflict(ErrorCode.CASE_LOCKED);
        }
        String fromQueue = moderationCase.getQueueName();
        requireQueueAccess(reviewer, fromQueue);

        String target = switch (moderationCase.getQueueName()) {
            case "SEV_LOW", "SEV_STANDARD", "COMMUNITY_ESCALATION", "LOW_CREDIBILITY" -> "SEV_HIGH";
            case "SEV_HIGH", "ACCOUNT_SECURITY" -> "SEV_CRITICAL";
            // Already at the top, or in a specialist queue with nowhere above it. Kept in place rather than
            // moved somewhere arbitrary: escalating a legal order into the critical queue would put it in
            // front of people without the permission to action it.
            default -> moderationCase.getQueueName();
        };
        String minimumRole = "SEV_CRITICAL".equals(target) ? "SENIOR_MODERATOR" : "MODERATOR";

        moderationCase.escalate(target, minimumRole);
        cases.save(moderationCase);

        Instant now = clock.instant();
        UUID noteId = Uuid7.generate();
        String body = escalationNoteBody(written, fromQueue, target);
        store.insertNote(noteId, caseId, reviewer.userId(), NOTE_KIND_ESCALATION, body, fromQueue, target, now);

        Map<String, Object> before = new LinkedHashMap<>();
        before.put("queue", fromQueue);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("queue", target);
        after.put("minimumRole", minimumRole);
        after.put("noteId", noteId.toString());
        after.put("kind", NOTE_KIND_ESCALATION);
        after.put("withNote", !written.isEmpty());
        after.put("length", written.length());
        audit.record(AuditRecorder.Entry.write(reviewer, "moderation.case.escalated", "MODERATION_CASE", caseId,
                moderationCase.getSubjectUserId(), null, before, after));

        log.info("Case {} escalated by {} from {} to {} ({})", caseId, reviewer.userId(), fromQueue, target,
                written.isEmpty() ? "no note" : "with note");
    }

    /** {@code moderation_case_note.kind} for an escalation (V1036's CHECK: {@code ESCALATION} or {@code COMMENT}). */
    static final String NOTE_KIND_ESCALATION = "ESCALATION";

    /**
     * The stored body of an escalation note: the reviewer's words, or — for an escalation without any — a plain
     * record of the move, since the body may not be blank (V1066).
     */
    static String escalationNoteBody(String written, String fromQueue, String toQueue) {
        if (written != null && !written.isBlank()) {
            return written.strip();
        }
        return fromQueue.equals(toQueue)
                ? "Escalated within " + fromQueue + " without a note."
                : "Escalated from " + fromQueue + " to " + toQueue + " without a note.";
    }

    /** Cases this reviewer currently holds. */
    @Transactional(readOnly = true)
    public List<CaseSummary> claimedBy(NexoraPrincipal reviewer) {
        return cases.findClaimedBy(reviewer.userId(), excludedReasonsFor(reviewer)).stream()
                .map(this::summarise).toList();
    }

    // ------------------------------------------------------------------ internals

    /**
     * Verifies the case is assigned to this reviewer.
     *
     * <p>{@code CASE_NOT_ASSIGNED} rather than {@code 404}: unlike content, the existence of a case is not
     * private from a moderator who can already read the queue it is in, and telling them "this is not yours"
     * is more useful than pretending it does not exist.
     */
    private CaseEntity requireAssigned(NexoraPrincipal reviewer, UUID caseId) {
        // Shared with decision/reopening: state and owner must be read under the row lock.
        // A waiter rechecks the committed owner/status instead of replaying a stale entity write.
        CaseEntity moderationCase = cases.findByIdForUpdate(caseId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.CASE_NOT_FOUND));
        if (moderationCase.getStatus() != CaseEntity.Status.IN_REVIEW
                || !reviewer.userId().equals(moderationCase.getAssigneeId())) {
            throw NexoraException.forbidden(ErrorCode.CASE_NOT_ASSIGNED);
        }
        return moderationCase;
    }

    /**
     * Refuses a queue the reviewer's role is below.
     *
     * <p>Checked against the reviewer's actual roles rather than a rank comparison. Rank is deliberately not a
     * permission-inheritance mechanism in this codebase ({@code Role.rank}'s comment says why), and a queue
     * whose minimum is {@code SENIOR_MODERATOR} must not admit an {@code ADMIN} who holds no enforcement
     * permission at all.
     */
    void requireQueueAccess(NexoraPrincipal reviewer, String queueName) {
        requireCurrentQueueAccess(reviewer, queueName);
    }

    static void requireCurrentQueueAccess(NexoraPrincipal reviewer, String queueName) {
        Set<Role> allowed = allowedRolesFor(queueName);
        boolean permitted = reviewer.roles().stream().anyMatch(allowed::contains);
        if (!permitted) {
            log.info("Reviewer {} with roles {} refused access to queue {}",
                    reviewer.userId(), reviewer.roles(), queueName);
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
    }

    /** The queues whose allowed roles are narrower than the default reviewer set. */
    private static final Set<String> RESTRICTED_QUEUES =
            Set.of("SEV_CRITICAL", "MINOR_SAFETY", "IP_LEGAL", "QUALITY_SAMPLE", "LEGAL_ORDERS");

    /**
     * The restricted queues this reviewer may <em>not</em> read, for the staff list and lookup surfaces.
     *
     * <p>A deny set rather than an allow set, because those surfaces are also reachable by roles that read reports
     * without working a queue (a {@code SUPPORT} agent holds {@code reports:report:read:any}). What they must not
     * see is the specialist queues' contents — a minor-safety or legal-order case — and that is exactly this set.
     * Always carries a sentinel, for the same empty-{@code ANY} reason as {@link #excludedReasonsFor}.
     */
    static Set<String> queuesDeniedTo(NexoraPrincipal reviewer) {
        return queuesDeniedToRoles(reviewer.roles());
    }

    /** Queue scope of roles independently proved current by the confirmation path. */
    static Set<String> queuesDeniedToRoles(Set<Role> roles) {
        Set<String> denied = new java.util.HashSet<>();
        denied.add("__NONE__");
        for (String queue : RESTRICTED_QUEUES) {
            Set<Role> allowed = allowedRolesFor(queue);
            if (roles.stream().noneMatch(allowed::contains)) {
                denied.add(queue);
            }
        }
        return denied;
    }

    /** Mirrors {@code moderation_queue.allowed_roles} from the seed. */
    private static Set<Role> allowedRolesFor(String queueName) {
        return switch (queueName) {
            case "SEV_CRITICAL", "MINOR_SAFETY", "IP_LEGAL", "QUALITY_SAMPLE" ->
                    Set.of(Role.SENIOR_MODERATOR, Role.TRUST_SAFETY_ADMIN);
            case "LEGAL_ORDERS" -> Set.of(Role.TRUST_SAFETY_ADMIN);
            default -> Set.of(Role.MODERATOR, Role.SENIOR_MODERATOR, Role.TRUST_SAFETY_ADMIN);
        };
    }

    /**
     * Reasons this reviewer has opted out of.
     *
     * <p>Always returns at least one element, because an empty {@code NOT IN ()} is a syntax error in SQL and
     * produces a failing query rather than an unfiltered one. The sentinel is a value no reason can equal.
     */
    Set<String> excludedReasonsFor(NexoraPrincipal reviewer) {
        Set<String> opted = optOuts.activeCategoriesFor(reviewer.userId(), clock.instant());
        if (opted.isEmpty()) {
            return Set.of("__NONE__");
        }
        Set<String> withSentinel = new java.util.HashSet<>(opted);
        withSentinel.add("__NONE__");
        return withSentinel;
    }

    CaseSummary summarise(CaseEntity moderationCase) {
        Instant now = clock.instant();
        return new CaseSummary(
                moderationCase.getId(),
                moderationCase.getReason().name(),
                moderationCase.getSeverity(),
                moderationCase.getQueueName(),
                moderationCase.getPriorityScore(),
                moderationCase.getEscalation() == CaseEntity.Escalation.IMMEDIATE,
                moderationCase.getStatus().name(),
                moderationCase.getTargetType(),
                moderationCase.getTargetId(),
                moderationCase.getDistinctReporters(),
                moderationCase.getSlaDeadline(),
                moderationCase.isOverdue(now),
                moderationCase.getCreatedAt());
    }

    /**
     * Before projecting a list of current attached reports (including withdrawn reports, whose words
     * remain in the case), refuse the complete case if any selected report is in the reviewer's
     * opted-out categories. No partial case or reason is disclosed.
     */
    void requireReportCategoriesVisible(NexoraPrincipal reviewer, List<ReportEntity> reports) {
        Set<String> excluded = excludedReasonsFor(reviewer);
        if (reports.stream().anyMatch(report -> excluded.contains(report.getReason().name()))) {
            throw NexoraException.notFound(ErrorCode.CASE_NOT_FOUND);
        }
    }

    /**
     * The full case, with the context a reviewer needs to decide.
     *
     * <p>Includes the subject's strike history and prior case count, because a decision without history is a
     * decision that treats a persistent bad actor identically to a first-time mistake. Does <b>not</b> include
     * the reporters' identities: knowing who reported changes nothing about whether content breaks a rule, and
     * it is the piece of information most dangerous to leak.
     */
    private CaseDetail detail(CaseEntity moderationCase, NexoraPrincipal reviewer) {
        Instant now = clock.instant();

        List<ReportEntity> caseReports = reports.findByCase(moderationCase.getId());
        // A secondary report joins an existing case without replacing its primary reason. The read gate
        // may have run before a concurrent append committed; recheck the exact rows about to be exposed.
        requireReportCategoriesVisible(reviewer, caseReports);
        List<ReportedDetail> details = new ArrayList<>(caseReports.size());
        for (ReportEntity report : caseReports) {
            details.add(new ReportedDetail(
                    report.getReason().name(),
                    report.getDetail(),
                    report.isWithdrawn(),
                    report.getCreatedAt()));
        }

        UUID subjectId = moderationCase.getSubjectUserId();
        SubjectContext subject = null;
        if (subjectId != null) {
            double activeWeight = strikes.findActiveFor(subjectId).stream()
                    .mapToDouble(strike -> strike.effectiveWeightAt(now))
                    .sum();
            subject = new SubjectContext(
                    subjectId,
                    accounts.findById(subjectId).map(AccountDirectory.Account::handle).orElse(null),
                    Math.round(activeWeight * 100.0) / 100.0,
                    strikes.findVisibleHistoryFor(subjectId, Limit.of(10)).size(),
                    cases.findBySubject(subjectId, Limit.of(25)).size(),
                    (int) reports.countDistinctReportersAgainst(subjectId, now.minus(Duration.ofDays(90))));
        }

        return new CaseDetail(
                summarise(moderationCase),
                moderationCase.getPolicyVersion(),
                moderationCase.getMinimumRole(),
                details,
                subject,
                reviewer.userId().equals(moderationCase.getAssigneeId()),
                decisions.findByCase(moderationCase.getId()).stream()
                        .map(decision -> new PriorDecision(
                                decision.getId(),
                                decision.getAction().name(),
                                decision.getPolicyRule(),
                                decision.isReversed(),
                                decision.getCreatedAt(),
                                decision.requiresConfirmation(),
                                decision.isConfirmed(),
                                decision.isLegacyUnsupportedQuarantine()))
                        .toList());
    }

    // ------------------------------------------------------------------ types

    public record QueueSummary(String queueName, long depth, long overdue, int hourlyCeiling) {
    }

    public record CaseSummary(
            UUID caseId,
            String reason,
            int severity,
            String queueName,
            int priorityScore,
            boolean escalated,
            String status,
            String targetType,
            UUID targetId,
            int distinctReporters,
            Instant slaDeadline,
            boolean overdue,
            Instant createdAt
    ) {
    }

    /**
     * @param lockToken must be presented with a decision. A stale one is a {@code 409}, so a reviewer whose
     *                  lock expired cannot decide from a page loaded twenty minutes ago
     */
    public record ClaimedCase(CaseDetail detail, UUID lockToken, Instant lockExpiresAt) {
    }

    public record CaseDetail(
            CaseSummary summary,
            Integer policyVersion,
            String minimumRole,
            List<ReportedDetail> reports,
            SubjectContext subject,
            boolean assignedToYou,
            List<PriorDecision> priorDecisions
    ) {
    }

    /** One report's contents. Deliberately carries no reporter id. */
    public record ReportedDetail(String reason, String detail, boolean withdrawn, Instant createdAt) {
        /** Never prints the detail. */
        @Override
        public String toString() {
            return "ReportedDetail[reason=%s, withdrawn=%s]".formatted(reason, withdrawn);
        }
    }

    /**
     * @param activeStrikeWeight the decayed total, so a year-old strike weighs less than last week's
     * @param distinctRecentReporters how many different people have reported this account in 90 days. A
     *                                pattern many people notice is different from one person's complaint
     */
    public record SubjectContext(
            UUID userId,
            String handle,
            double activeStrikeWeight,
            int visibleStrikes,
            int priorCases,
            int distinctRecentReporters
    ) {
    }

    public record PriorDecision(UUID decisionId, String action, String policyRule,
                                boolean reversed, Instant createdAt,
                                boolean requiresConfirmation, boolean confirmed,
                                boolean legacyUnsupportedQuarantine) {
    }

    /**
     * The reviewer wellbeing opt-out lookup.
     *
     * <p>A port rather than a repository reference so {@link CaseService} does not need an entity for a table
     * it only reads a set of strings from — and so the "always include a sentinel" rule that keeps
     * {@code NOT IN} valid lives in one place.
     */
    public interface WellbeingOptOutRepositoryPort {

        /** Serialize this reviewer's claim selection with their own preference mutation. */
        void lockReviewer(UUID reviewerId);

        /** Categories this reviewer has opted out of, excluding expired opt-outs. */
        Set<String> activeCategoriesFor(UUID reviewerId, Instant now);
    }
}
