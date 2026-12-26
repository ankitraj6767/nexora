package com.nexora.moderation.domain;

import com.nexora.moderation.infrastructure.AppealRepository;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Appeals.
 *
 * <h2>An appeal can never make things worse</h2>
 * {@link AppealEntity.Outcome} has no rung above the original decision, and
 * {@link #decide} refuses a modification that increases severity. This is the property the whole feature rests
 * on: if appealing could raise a penalty, the people most likely to have been wrongly penalised — somebody
 * caught by automatic containment, somebody whose post was misread, somebody writing in a language the reviewer
 * does not speak — would not risk it. A risky appeal is not a right.
 *
 * <h2>Never the original decider</h2>
 * Enforced in three places, and the redundancy is deliberate:
 *
 * <ul>
 *   <li>{@link #assign} refuses the original decider.</li>
 *   <li>{@link #decide} refuses again, because assignment and decision are separate calls and the second is
 *       the one that matters.</li>
 *   <li>The schema carries {@code CHECK (decided_by IS DISTINCT FROM appellant_id)}, which catches what no
 *       service check can: a data fix, a migration, an admin tool.</li>
 * </ul>
 *
 * <p>An appeal reviewed by the person being appealed against is not an appeal, so the guarantee is worth
 * holding more than once.
 *
 * <h2>One appeal per decision</h2>
 * Unlimited appeals are a denial-of-service on the appeals queue, and the appeals queue is the one whose depth
 * directly determines how long a wrongly-penalised person stays penalised. A second appeal needs genuinely new
 * information and a specific permission.
 */
@Service
public class AppealService {

    private static final Logger log = LoggerFactory.getLogger(AppealService.class);

    /**
     * How long an appeal may sit.
     *
     * <p>Seven days, which is long by the standards of the case queues and is the honest number: appeals need a
     * reviewer who was not involved and who has the context to second-guess a colleague, and there are fewer of
     * those. Publishing a deadline we miss would be worse than publishing a realistic one.
     */
    private static final Duration APPEAL_SLA = Duration.ofDays(7);

    /**
     * How long after a decision an appeal may be filed.
     *
     * <p>Ninety days. Long enough that somebody who was suspended and stopped opening the app still has a
     * route, short enough that evidence still exists — content is retained through the appeal window
     * specifically so a successful appeal can restore something, and that retention is not indefinite.
     */
    private static final Duration APPEAL_WINDOW = Duration.ofDays(90);

    private final AppealRepository appeals;
    private final DecisionRepository decisions;
    private final CaseRepository cases;
    private final EnforcementService enforcement;
    private final DecisionService.ModerationAuditPort audit;
    private final Clock clock;

    public AppealService(AppealRepository appeals,
                         DecisionRepository decisions,
                         CaseRepository cases,
                         EnforcementService enforcement,
                         DecisionService.ModerationAuditPort audit,
                         Clock clock) {
        this.appeals = appeals;
        this.decisions = decisions;
        this.cases = cases;
        this.enforcement = enforcement;
        this.audit = audit;
        this.clock = clock;
    }

    /**
     * Files an appeal against a decision about the caller's own account.
     *
     * @throws NexoraException {@code NOT_FOUND} when the decision does not exist or is not about this account,
     *         {@code CONFLICT} when it has already been appealed, {@code GONE} when the window has closed,
     *         {@code UNPROCESSABLE} when the decision has already been reversed
     */
    @Transactional
    public Filed file(NexoraPrincipal appellant, UUID decisionId, String statement,
                      String structuredReason) {
        DecisionEntity decision = decisions.findById(decisionId)
                // 404 for a decision about somebody else. Confirming it exists would let anybody probe whether
                // a particular account has been penalised.
                .filter(candidate -> appellant.userId().equals(candidate.getSubjectUserId()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        if (decision.isReversed()) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "This decision has already been reversed. There's nothing left to appeal.");
        }

        Instant now = clock.instant();
        Instant appealStart = decision.isCommunityQuarantineV1() && decision.isConfirmed()
                ? decision.getConfirmedAt() : decision.getCreatedAt();
        if (appealStart.plus(APPEAL_WINDOW).isBefore(now)) {
            throw new NexoraException(ErrorCode.GONE,
                    "The window for appealing this has closed.");
        }

        if (appeals.findByDecision(decisionId).isPresent()) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        AppealEntity appeal = new AppealEntity(
                Uuid7.generate(),
                decisionId,
                appellant.userId(),
                normalise(statement),
                structuredReason,
                now,
                now.plus(APPEAL_SLA));
        appeals.save(appeal);

        log.info("Appeal {} filed by {} against decision {}",
                appeal.getId(), appellant.userId(), decisionId);

        return new Filed(appeal.getId(), appeal.getSlaDeadline());
    }

    /** The caller's own appeals. */
    @Transactional(readOnly = true)
    public List<Mine> mine(NexoraPrincipal appellant, int limit) {
        return appeals.findByAppellant(appellant.userId(), Limit.of(Math.max(1, Math.min(limit, 50))))
                .stream()
                .map(appeal -> new Mine(
                        appeal.getId(),
                        appeal.getDecisionId(),
                        appeal.getStatus().name(),
                        appeal.getOutcome() == null ? null : appeal.getOutcome().name(),
                        // The outcome note is shown, because an appeal decision the appellant cannot read is
                        // not an answer. It is written for them, unlike a case rationale.
                        appeal.getOutcomeNote(),
                        appeal.getSlaDeadline(),
                        appeal.getCreatedAt(),
                        appeal.getDecidedAt()))
                .toList();
    }

    /**
     * The appeals queue, longest-waiting first. Queue readers who may not decide an appeal retain its
     * routing metadata, but only an eligible independent reviewer gets the original decision context.
     * That is the action and rule the appellant already received, never the internal rationale or identity.
     */
    @Transactional(readOnly = true)
    public List<Queued> queue(NexoraPrincipal reviewer, int limit) {
        if (!reviewer.hasPermission(Permission.APPEALS_APPEAL_READ_ANY)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        Instant now = clock.instant();
        List<AppealEntity> queued = appeals.findQueue(Limit.of(Math.max(1, Math.min(limit, 50))));
        boolean canAssignAppeals = reviewer.hasPermission(Permission.APPEALS_APPEAL_ASSIGN);
        boolean canDecideAppeals = reviewer.hasPermission(Permission.APPEALS_APPEAL_DECIDE);
        Map<UUID, DecisionRepository.AppealReviewRow> originals =
                queued.isEmpty() || (!canAssignAppeals && !canDecideAppeals) ? Map.of()
                        : decisions.findAppealReviewRows(queued.stream().map(AppealEntity::getDecisionId).toList())
                                .stream().collect(Collectors.toMap(DecisionRepository.AppealReviewRow::getDecisionId,
                                        Function.identity()));

        return queued.stream().map(appeal -> {
            DecisionRepository.AppealReviewRow original = originals.get(appeal.getDecisionId());
            boolean independent = original != null
                    && appeal.getAppellantId().equals(original.getSubjectUserId())
                    && !reviewer.userId().equals(appeal.getAppellantId())
                    && !reviewer.userId().equals(original.getDecidedBy())
                    && !(Short.valueOf((short) 1).equals(original.getCommunityEnforcementVersion())
                        && reviewer.userId().equals(original.getConfirmedBy()));
            boolean canAssign = independent && canAssignAppeals && appeal.getStatus() == AppealEntity.Status.RECEIVED;
            boolean canDecide = independent && canDecideAppeals
                    && (!(DecisionEntity.Action.valueOf(original.getAction()).requiresSeniorApproval()
                          || Short.valueOf((short) 1).equals(original.getCommunityEnforcementVersion()))
                        || reviewer.hasPermission(Permission.APPEALS_APPEAL_DECIDE_SEVERE));

            OriginalDecisionContext context = canDecide
                    ? new OriginalDecisionContext(original.getCaseId(), original.getAction(),
                            original.getPolicyRule(), original.getDurationSeconds())
                    : null;
            return new Queued(appeal.getId(), appeal.getDecisionId(), appeal.getStatus().name(),
                    appeal.getSlaDeadline(), appeal.getSlaDeadline().isBefore(now), appeal.getStatement(),
                    appeal.getStructuredReason(), appeal.getCreatedAt(), canAssign, canDecide, context);
        }).toList();
    }

    /**
     * Assigns an appeal to a reviewer.
     *
     * @throws NexoraException {@code FORBIDDEN} when the reviewer made the original decision,
     *         {@code CONFLICT} when the appeal is already decided or assigned to another reviewer
     */
    @Transactional
    public void assign(NexoraPrincipal reviewer, UUID appealId) {
        AppealEntity appeal = appeals.findByIdForUpdate(appealId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.APPEAL_NOT_FOUND));

        if (appeal.isDecided()) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        requireNotOriginalDecider(reviewer, appeal);

        // The queue offers assignment only on RECEIVED appeals. A stale control must not
        // overwrite a colleague's in-review assignment after the row lock is acquired.
        if (appeal.getStatus() == AppealEntity.Status.IN_REVIEW) {
            if (reviewer.userId().equals(appeal.getAssigneeId())) {
                return; // Retry by the same reviewer, with no second state write.
            }
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        appeal.assignTo(reviewer.userId());
        appeals.save(appeal);
        log.info("Appeal {} assigned to {}", appealId, reviewer.userId());
    }

    /**
     * Decides an appeal.
     *
     * <p>On {@code OVERTURNED} the original decision is reversed and its consequences undone: the strike is
     * expunged rather than expired, the restriction lifted rather than shortened, the label removed. On
     * {@code MODIFIED} the same reversal happens and the reviewer is expected to record a new, lesser decision
     * — which is why modification does not try to mutate the original. Editing a decision in place would lose
     * the record that we got it wrong.
     *
     * @throws NexoraException {@code FORBIDDEN} when the reviewer made the original decision or lacks the
     *         permission, {@code CONFLICT} when the appeal is already decided,
     *         {@code JUSTIFICATION_REQUIRED} when an outcome that changes the original carries no explanation
     */
    @Transactional
    public Decided decide(NexoraPrincipal reviewer, UUID appealId, String outcomeValue, String note) {
        AppealEntity appeal = appeals.findByIdForUpdate(appealId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.APPEAL_NOT_FOUND));

        if (appeal.isDecided()) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        if (!reviewer.hasPermission(Permission.APPEALS_APPEAL_DECIDE)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        // Read the original under the shared lock before checking state or reviewer identity. A prior
        // ordinary read could leave a stale managed entity in the persistence context while confirmation
        // commits; the first read in this transaction must be the locking read.
        if (reviewer.userId().equals(appeal.getAppellantId())) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        DecisionEntity decision = decisions.findByIdForUpdate(appeal.getDecisionId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        requireDifferentDecider(reviewer, appeal, decision);

        AppealEntity.Outcome outcome = parseOutcome(outcomeValue);

        // Severe originals need the severe appeal permission. Otherwise a reviewer who cannot issue a permanent
        // ban could uphold one, which is the same power exercised from the other direction.
        if (decision.requiresConfirmation()
                && !reviewer.hasPermission(Permission.APPEALS_APPEAL_DECIDE_SEVERE)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }

        if (decision.isReversed()) {
            throw new NexoraException(ErrorCode.CONFLICT, "This decision was already reversed on appeal.");
        }

        String explanation = normalise(note);
        if (outcome.reversesTheDecision() && explanation == null) {
            // Overturning without saying why leaves the appellant with a reversal they cannot learn from and
            // the original reviewer with no feedback. Both are the point of the outcome note.
            throw new NexoraException(ErrorCode.JUSTIFICATION_REQUIRED,
                    "Explain what changed. The appellant sees this.");
        }

        // Lock the case before reversing or reopening it. A replacement decision uses the same lock.
        CaseEntity correctionCase = null;
        if (outcome == AppealEntity.Outcome.MODIFIED) {
            if (decision.getAction() == DecisionEntity.Action.NO_ACTION) {
                throw NexoraException.validation("outcome", "APPEAL_REDUCTION_REQUIRED",
                        "There is no lower action. Choose the outcome that reflects the review.");
            }
            correctionCase = cases.findByIdForUpdate(decision.getCaseId())
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.CASE_NOT_FOUND));
            if (!decisions.findPendingAppealCorrections(decision.getCaseId()).isEmpty()) {
                throw new NexoraException(ErrorCode.CONFLICT,
                        "This case already has an unresolved appeal correction.");
            }
        }

        Instant now = clock.instant();
        appeal.decide(reviewer.userId(), outcome, explanation, now);
        appeals.save(appeal);

        boolean reversed = false;
        if (outcome.reversesTheDecision()) {
            decision.reverse(appeal.getId(), now);
            decisions.save(decision);
            enforcement.reverse(decision, reviewer.userId(),
                    "Reversed by appeal " + appeal.getId());
            reversed = true;

            // Reopen the case on a modification so the reviewer can record the lesser decision against it. An
            // overturn needs no reopening: the answer is that nothing should have happened.
            if (correctionCase != null) {
                correctionCase.reopen();
                cases.save(correctionCase);
            }
        }

        audit.recordAppealOutcome(reviewer, appeal, decision);

        log.info("Appeal {} decided {} by {} (original decision {} reversed={})",
                appealId, outcome, reviewer.userId(), decision.getId(), reversed);

        return new Decided(appealId, outcome.name(), reversed);
    }

    // ------------------------------------------------------------------ internals

    /**
     * Refuses the original decider, and the appellant.
     *
     * <p>The appellant check looks redundant against the schema constraint and is not: the constraint fires at
     * flush time with a database error, and a user reviewing their own appeal deserves a comprehensible refusal
     * rather than a 500.
     */
    private void requireNotOriginalDecider(NexoraPrincipal reviewer, AppealEntity appeal) {
        if (reviewer.userId().equals(appeal.getAppellantId())) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        decisions.findById(appeal.getDecisionId())
                .ifPresent(decision -> requireDifferentDecider(reviewer, appeal, decision));
    }

    private static void requireDifferentDecider(NexoraPrincipal reviewer, AppealEntity appeal,
                                                DecisionEntity decision) {
        if (reviewer.userId().equals(decision.getDecidedBy())
                || (decision.isCommunityQuarantineV1() && reviewer.userId().equals(decision.getConfirmedBy()))) {
            log.info("Reviewer {} refused their own decision's appeal {}", reviewer.userId(), appeal.getId());
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
    }

    private static AppealEntity.Outcome parseOutcome(String value) {
        if (value == null || value.isBlank()) {
            throw NexoraException.validation("outcome", "REQUIRED", "Choose an outcome.");
        }
        try {
            return AppealEntity.Outcome.valueOf(value.trim().toUpperCase(java.util.Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw NexoraException.validation("outcome", "UNKNOWN", "That isn't an outcome we recognise.");
        }
    }

    private static String normalise(String text) {
        if (text == null) {
            return null;
        }
        String trimmed = text.strip();
        if (trimmed.isEmpty()) {
            return null;
        }
        return trimmed.length() > 2000 ? trimmed.substring(0, 2000) : trimmed;
    }

    // ------------------------------------------------------------------ types

    public record Filed(UUID appealId, Instant slaDeadline) {
    }

    public record Mine(
            UUID appealId,
            UUID decisionId,
            String status,
            String outcome,
            String outcomeNote,
            Instant slaDeadline,
            Instant createdAt,
            Instant decidedAt
    ) {
    }

    public record Queued(
            UUID appealId,
            UUID decisionId,
            String status,
            Instant slaDeadline,
            boolean overdue,
            String statement,
            String structuredReason,
            Instant createdAt,
            boolean canAssign,
            boolean canDecide,
            OriginalDecisionContext originalDecision
    ) {
        /** Never prints the statement: it is what a user wrote about their own case. */
        @Override
        public String toString() {
            return "Queued[appealId=%s, status=%s, overdue=%s]".formatted(appealId, status, overdue);
        }
    }

    /** The original enforcement facts already disclosed to the appellant, without staff-only detail. */
    public record OriginalDecisionContext(UUID caseId, String action, String policyRule, Integer durationSeconds) {
    }

    public record Decided(UUID appealId, String outcome, boolean originalReversed) {
    }
}
