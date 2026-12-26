package com.nexora.moderation.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.ModerationQueryStore;
import com.nexora.moderation.infrastructure.SafetyLabelRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Staff-raised cases: a reviewer puts a piece of content or an account into the queue without a user report.
 *
 * <h2>It enters the ordinary path, and nothing else</h2>
 * The case is opened exactly as report intake opens one — same policy lookup, same queue routing, same triage score,
 * same containment for an immediate-escalation reason — with {@code source_type = STAFF_RAISED} and no report row.
 * It is then claimed from its queue and decided through {@code POST /moderation/cases/{id}/decision} like any
 * other. Opening is not deciding: the person who opens a case gets no lock token and no shortcut, and the
 * reviewer-rate ceiling, queue role floors and two-person control all apply to whoever decides it.
 *
 * <h2>Idempotent against the open case</h2>
 * One target, one open case — the rule {@code ReportService} enforces for reports, under the same row lock
 * ({@code CaseRepository.findOpenForTarget} is {@code PESSIMISTIC_WRITE}). A second open request, or a request for
 * content that users have already reported, returns the existing case and records the staff note on it rather than
 * creating a parallel case two reviewers might decide differently.
 *
 * <h2>Severity may be raised, never lowered</h2>
 * The policy's severity for the reason is the floor. A staff member who knows more than the reason conveys can
 * move a case up — which re-routes it to the queue that works that severity — but cannot move a child-safety case
 * into the low-severity queue by typing a {@code 1}.
 *
 * <h2>Audited in the same transaction</h2>
 * Through {@link AuditRecorder} (the platform form of the {@code AdminAuditTrail} write, for modules that cannot
 * import {@code admin}): {@code Propagation.MANDATORY}, so a case whose audit row fails is not opened.
 */
@Service
public class StaffCaseService {

    private static final Logger log = LoggerFactory.getLogger(StaffCaseService.class);

    private final CaseRepository cases;
    private final CaseService caseService;
    private final StaffTargetResolver targets;
    private final PolicyCatalogue policies;
    private final TriageScorer scorer;
    private final AccountStandingService standing;
    private final AccountDirectory accounts;
    private final SafetyLabelRepository labels;
    private final ModerationQueryStore store;
    private final AuditRecorder audit;
    private final Clock clock;

    public StaffCaseService(CaseRepository cases,
                            CaseService caseService,
                            StaffTargetResolver targets,
                            PolicyCatalogue policies,
                            TriageScorer scorer,
                            AccountStandingService standing,
                            AccountDirectory accounts,
                            SafetyLabelRepository labels,
                            ModerationQueryStore store,
                            AuditRecorder audit,
                            Clock clock) {
        this.cases = cases;
        this.caseService = caseService;
        this.targets = targets;
        this.policies = policies;
        this.scorer = scorer;
        this.standing = standing;
        this.accounts = accounts;
        this.labels = labels;
        this.store = store;
        this.audit = audit;
        this.clock = clock;
    }

    /**
     * Opens a case, or returns the one already open for the target.
     *
     * @throws NexoraException {@code FORBIDDEN} for a message target, {@code VALIDATION_FAILED} for an unknown
     *         reason, type or severity, {@code NOT_FOUND} when the target does not exist
     */
    @Transactional
    public Opened open(NexoraPrincipal actor, Command command) {
        String type = StaffTargetResolver.normaliseType(command.targetType());
        ReportReason reason = ReportReason.parse(command.reason())
                .orElseThrow(() -> NexoraException.validation("reason", "UNKNOWN",
                        "Choose a reason from the list."));
        Integer requestedSeverity = command.severity();
        if (requestedSeverity != null && (requestedSeverity < 1 || requestedSeverity > 5)) {
            throw NexoraException.validation("severity", "OUT_OF_RANGE", "Severity is 1 to 5.");
        }
        String note = command.note() == null ? "" : command.note().strip();
        if (note.isEmpty()) {
            throw NexoraException.validation("note", "REQUIRED", "Say why this needs review.");
        }

        StaffTargetResolver.Resolved target = targets.resolve(type, command.targetId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        Instant now = clock.instant();

        // Same resolved target namespace as ReportService, including aliases such as USER/PROFILE.
        // A first staff case and a first user report must converge even when no case exists yet.
        cases.lockTargetCase(target.type(), target.id());
        Optional<CaseEntity> existing = cases.findOpenForTarget(target.type(), target.id());
        if (existing.isPresent()) {
            return joinExisting(actor, existing.get(), reason, note, now);
        }

        PolicyCatalogue.Policy policy = policies.inForce();
        PolicyCatalogue.ReasonPolicy reasonPolicy = policy.of(reason);
        if (requestedSeverity != null && requestedSeverity > reasonPolicy.severity()) {
            reasonPolicy = new PolicyCatalogue.ReasonPolicy(reason, requestedSeverity, reasonPolicy.sla(),
                    reasonPolicy.autoAction(), reasonPolicy.escalation());
        }

        CaseEntity moderationCase = CaseEntity.open(
                Uuid7.generate(),
                reason,
                reasonPolicy,
                CaseEntity.SourceType.STAFF_RAISED,
                target.ownerId(),
                target.type(),
                target.id(),
                reasonPolicy.severity() >= 5 ? "SENIOR_MODERATOR" : "MODERATOR",
                policy.version(),
                now);
        if (target.ownerId() != null) {
            moderationCase.recordSubjectLocale(SubjectLocale.of(accounts.findById(target.ownerId()).orElse(null)));
        }
        moderationCase.setPriorityScore(scorer.score(reason, policy, new TriageScorer.Signals(
                1,
                ownerIsMinor(target.ownerId()),
                strikeWeight(target.ownerId()),
                // Neutral. A staff member is not a reporter with a track record, and inventing a high
                // credibility for them would let "raised by staff" outrank the same content reported by users.
                0.5,
                0L,
                false,
                0.0,
                false,
                0.0)));
        // Flushed now: the note below is a JDBC insert with a foreign key to this row.
        cases.saveAndFlush(moderationCase);

        boolean contained = containIfRequired(actor, moderationCase, reason, now);
        store.insertNote(Uuid7.generate(), moderationCase.getId(), actor.userId(), "COMMENT", note, null, null, now);

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("created", true);
        after.put("reason", reason.name());
        after.put("severity", moderationCase.getSeverity());
        after.put("queue", moderationCase.getQueueName());
        after.put("sourceType", CaseEntity.SourceType.STAFF_RAISED.name());
        after.put("targetType", type);
        after.put("targetId", target.id().toString());
        after.put("containment", contained);
        audit.record(AuditRecorder.Entry.write(actor, "moderation.case.opened", "MODERATION_CASE",
                moderationCase.getId(), target.ownerId(), note, Map.of(), after));

        log.info("Staff case {} opened by {} on {}/{} (reason={}, sev={}, queue={}, score={}, contained={})",
                moderationCase.getId(), actor.userId(), type, target.id(), reason, moderationCase.getSeverity(),
                moderationCase.getQueueName(), moderationCase.getPriorityScore(), contained);

        return new Opened(true, moderationCase.getId(), caseService.summarise(moderationCase), contained);
    }

    /**
     * The target already has an open case: attach the note to it and return it.
     *
     * <p>The summary is withheld when the existing case sits in a queue the caller's roles do not admit, or in a
     * category they have opted out of. They learn that a case exists (they would find out by opening one anyway) and
     * its id, and nothing about it — the same line {@code CaseService.read} draws.
     */
    private Opened joinExisting(NexoraPrincipal actor, CaseEntity existing, ReportReason reason, String note,
                                Instant now) {
        store.insertNote(Uuid7.generate(), existing.getId(), actor.userId(), "COMMENT", note, null, null, now);

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("created", false);
        after.put("requestedReason", reason.name());
        audit.record(AuditRecorder.Entry.write(actor, "moderation.case.joined", "MODERATION_CASE",
                existing.getId(), existing.getSubjectUserId(), note, Map.of(), after));

        boolean visible = !CaseService.queuesDeniedTo(actor).contains(existing.getQueueName())
                && !caseService.excludedReasonsFor(actor).contains(existing.getReason().name());
        log.info("Staff case request by {} on {}/{} joined existing case {}", actor.userId(),
                existing.getTargetType(), existing.getTargetId(), existing.getId());
        return new Opened(false, existing.getId(), visible ? caseService.summarise(existing) : null, false);
    }

    /**
     * {@code PENDING_REVIEW} containment for an immediate-escalation reason, exactly as report intake applies it.
     *
     * <p>Not a decision: no strike, nothing in the author's history, lifted without a record against them. Never
     * overwrites an existing label — a {@code REMOVED} label is a decision and must not be downgraded.
     */
    private boolean containIfRequired(NexoraPrincipal actor, CaseEntity moderationCase, ReportReason reason,
                                      Instant now) {
        if (!reason.isImmediateEscalation()) {
            return false;
        }
        // Container readers do not consume a PENDING_REVIEW label. Keep urgent queue routing,
        // but never record or promise containment which does not actually withhold the container.
        if ("COMMUNITY".equals(moderationCase.getTargetType()) || "PAGE".equals(moderationCase.getTargetType())) {
            return false;
        }
        SafetyLabelEntity.ContentType contentType;
        try {
            contentType = SafetyLabelEntity.ContentType.valueOf(moderationCase.getTargetType());
        } catch (IllegalArgumentException e) {
            return false;
        }
        if (labels.findActive(contentType.name(), moderationCase.getTargetId()).isPresent()) {
            return true;
        }
        labels.save(new SafetyLabelEntity(
                Uuid7.generate(),
                contentType,
                moderationCase.getTargetId(),
                SafetyLabelEntity.LabelType.PENDING_REVIEW,
                "Limited while we review a staff-raised case",
                moderationCase.getId(),
                actor.userId(),
                now));
        log.warn("Containment applied to {}/{} pending review of staff case {} (reason={})",
                contentType, moderationCase.getTargetId(), moderationCase.getId(), reason);
        return true;
    }

    private boolean ownerIsMinor(UUID ownerId) {
        if (ownerId == null) {
            return false;
        }
        return accounts.findById(ownerId)
                .map(account -> account.ageBand() != null && account.ageBand().isMinor())
                .orElse(false);
    }

    private double strikeWeight(UUID ownerId) {
        if (ownerId == null) {
            return 0.0;
        }
        try {
            return standing.standingOf(ownerId).activeStrikeWeight();
        } catch (RuntimeException e) {
            return 0.0;
        }
    }

    // ------------------------------------------------------------------ types

    /**
     * @param severity optional; raises the policy severity for the reason, never lowers it
     * @param note     why this needs review. Stored as a case note and as the audit row's reason
     */
    public record Command(String targetType, UUID targetId, String reason, String note, Integer severity) {
        /** Never prints the note: it is staff prose about a user. */
        @Override
        public String toString() {
            return "Command[target=%s/%s, reason=%s, severity=%s]".formatted(targetType, targetId, reason, severity);
        }
    }

    /**
     * @param created   false when an open case already existed and this returned it
     * @param summary   the case as a queue shows it; null when an existing case is outside the caller's queues or
     *                  opt-outs
     * @param contained true when the content is (now or already) hidden pending review
     */
    public record Opened(boolean created, UUID caseId, CaseService.CaseSummary summary, boolean contained) {
    }
}
