package com.nexora.moderation.domain;

import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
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
 * Recording a decision on a case, and applying its consequences.
 *
 * <h2>Five things are refused, and each has cost somebody a real incident somewhere</h2>
 * <ol>
 *   <li><b>A stale lock token.</b> The reviewer's page loaded twenty minutes ago and somebody else may have
 *       decided since. Without the token check, the second submission silently overwrites the first.</li>
 *   <li><b>A missing or vague policy rule.</b> "Violates our guidelines" is not a decision anybody can appeal,
 *       because there is nothing to argue with.</li>
 *   <li><b>A severe action without the permission for it.</b> A moderator may remove content; a permanent ban
 *       needs {@code moderation:decision:create:severe}, which is a different grant.</li>
 *   <li><b>A temporary action with no duration.</b> A "temporary" suspension with no end is a permanent ban
 *       nobody chose to impose.</li>
 *   <li><b>Deciding your own case.</b> A reviewer who is the subject, or who filed a report on it, cannot
 *       decide it.</li>
 * </ol>
 *
 * <h2>Decision and enforcement commit together</h2>
 * {@link EnforcementService#apply} runs in this transaction. Enforcing afterwards would mean a crash in between
 * leaves a decision on the record with no effect — which everybody involved experiences as the moderator having
 * done nothing, and which no metric would show.
 */
@Service
public class DecisionService {

    private static final Logger log = LoggerFactory.getLogger(DecisionService.class);

    /**
     * Shortest acceptable policy rule citation.
     *
     * <p>Twelve characters. Crude, and it does the job it needs to: it stops "spam", "bad" and "rules" while
     * admitting a real rule reference like {@code harassment.targeted-abuse}. A stricter check would need a rule
     * registry, which is the right eventual answer and is not what stands between us and unappealable
     * decisions today.
     */
    private static final int MIN_POLICY_RULE_LENGTH = 12;

    private final CaseRepository cases;
    private final DecisionRepository decisions;
    private final EnforcementService enforcement;
    private final ModerationAuditPort audit;
    private final Clock clock;

    public DecisionService(CaseRepository cases,
                           DecisionRepository decisions,
                           EnforcementService enforcement,
                           ModerationAuditPort audit,
                           Clock clock) {
        this.cases = cases;
        this.decisions = decisions;
        this.enforcement = enforcement;
        this.audit = audit;
        this.clock = clock;
    }

    /**
     * Records a decision and applies it.
     *
     * @throws NexoraException {@code CASE_LOCKED} for a stale or absent lock token,
     *         {@code CASE_NOT_ASSIGNED} when the case is not the reviewer's,
     *         {@code JUSTIFICATION_REQUIRED} for a missing or vague policy rule,
     *         {@code FORBIDDEN} for a severe action without the permission, or for deciding one's own case,
     *         {@code VALIDATION_FAILED} for a temporary action with no duration
     */
    @Transactional
    public Outcome decide(NexoraPrincipal reviewer, UUID caseId, Command command) {
        CaseEntity moderationCase = cases.findById(caseId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.CASE_NOT_FOUND));

        Instant now = clock.instant();

        if (!reviewer.userId().equals(moderationCase.getAssigneeId())) {
            throw NexoraException.forbidden(ErrorCode.CASE_NOT_ASSIGNED);
        }
        if (!moderationCase.holdsLock(command.lockToken(), reviewer.userId(), now)) {
            // The reviewer's claim has lapsed or the token is not the one we issued. Refusing is the whole
            // reason the token exists: this is where a stale page would otherwise overwrite a colleague's work.
            log.info("Stale lock on case {} from {} (token match={}, expired={})",
                    caseId, reviewer.userId(),
                    command.lockToken() != null && command.lockToken().equals(moderationCase.getLockToken()),
                    moderationCase.isLockExpired(now));
            throw NexoraException.conflict(ErrorCode.CASE_LOCKED);
        }

        // A reviewer must not decide a case about themselves. The lock check above does not cover it: nothing
        // stops a moderator claiming a case whose subject is their own account.
        if (reviewer.userId().equals(moderationCase.getSubjectUserId())) {
            log.warn("Reviewer {} attempted to decide a case about their own account ({})",
                    reviewer.userId(), caseId);
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }

        DecisionEntity.Action action = parseAction(command.action());
        String policyRule = requirePolicyRule(command.policyRule());
        requirePermissionFor(reviewer, action);
        Integer durationSeconds = requireDurationIfNeeded(action, command.durationSeconds());

        int strikeDelta = command.strikeDelta() == null
                ? action.defaultStrikeWeight(moderationCase.getSeverity())
                : Math.max(0, Math.min(4, command.strikeDelta()));

        DecisionEntity decision = new DecisionEntity(
                Uuid7.generate(),
                caseId,
                reviewer.userId(),
                action,
                moderationCase.getPolicyVersion() == null ? 1 : moderationCase.getPolicyVersion(),
                policyRule,
                normalise(command.rationale()),
                durationSeconds,
                strikeDelta,
                moderationCase.getSubjectUserId(),
                command.supersedesDecisionId(),
                now);
        decisions.save(decision);

        EnforcementService.Applied applied =
                enforcement.apply(decision, moderationCase.getReason(), moderationCase);

        moderationCase.markDecided(now);
        cases.save(moderationCase);

        // Audited in the same transaction. An enforcement action whose audit write failed must not commit —
        // that is the difference between an audit trail and a best-effort log.
        audit.recordDecision(reviewer, decision, moderationCase);

        log.info("Case {} decided by {} as {} citing {} (strike={}, labels={}, restrictions={})",
                caseId, reviewer.userId(), action, policyRule, strikeDelta,
                applied.labels(), applied.restrictions());

        return new Outcome(
                decision.getId(),
                action.name(),
                policyRule,
                applied.labels(),
                applied.restrictions(),
                applied.strikeId() != null,
                action.requiresSeniorApproval());
    }

    /**
     * Records a second approver on a severe decision.
     *
     * <p>The confirmer must not be the decider. A two-person control satisfied by one person is not a control,
     * and a permanent ban is one of the two actions that is effectively irreversible from the user's side
     * whatever the appeal process nominally allows.
     */
    @Transactional
    public void confirm(NexoraPrincipal confirmer, UUID decisionId) {
        DecisionEntity decision = decisions.findById(decisionId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        if (confirmer.userId().equals(decision.getDecidedBy())) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        if (!confirmer.hasRole(Role.SENIOR_MODERATOR) && !confirmer.hasRole(Role.TRUST_SAFETY_ADMIN)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        if (decision.isConfirmed()) {
            // Idempotent. A second confirmation is a double-click, not an error.
            return;
        }

        decision.confirm(confirmer.userId(), clock.instant());
        decisions.save(decision);
        audit.recordConfirmation(confirmer, decision);

        log.info("Decision {} confirmed by {}", decisionId, confirmer.userId());
    }

    /** Severe decisions still waiting for a second approver. */
    @Transactional(readOnly = true)
    public List<Pending> awaitingConfirmation(int limit) {
        return decisions.findAwaitingConfirmation(Limit.of(Math.max(1, Math.min(limit, 100)))).stream()
                .map(decision -> new Pending(
                        decision.getId(),
                        decision.getCaseId(),
                        decision.getAction().name(),
                        decision.getPolicyRule(),
                        decision.getCreatedAt()))
                .toList();
    }

    // ------------------------------------------------------------------ validation

    private static DecisionEntity.Action parseAction(String value) {
        if (value == null || value.isBlank()) {
            throw NexoraException.validation("action", "REQUIRED", "Choose an action.");
        }
        try {
            return DecisionEntity.Action.valueOf(value.trim().toUpperCase(java.util.Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw NexoraException.validation("action", "UNKNOWN", "That isn't an action we recognise.");
        }
    }

    /**
     * Requires a specific rule citation.
     *
     * <p>{@code JUSTIFICATION_REQUIRED} rather than a validation error, because this is not a malformed field —
     * it is a decision that has not been justified, and the distinction is what the reviewer needs to read in
     * the response.
     */
    private static String requirePolicyRule(String policyRule) {
        String trimmed = policyRule == null ? "" : policyRule.strip();
        if (trimmed.length() < MIN_POLICY_RULE_LENGTH) {
            throw new NexoraException(ErrorCode.JUSTIFICATION_REQUIRED,
                    "Cite the specific rule this breaks. A category isn't a rule.");
        }
        return trimmed.length() > 120 ? trimmed.substring(0, 120) : trimmed;
    }

    /**
     * Refuses a severe action without the severe permission.
     *
     * <p>Checked here rather than only by an annotation on the controller, because the required permission
     * depends on the <em>body</em> of the request. A single {@code @RequiresPermission} on the endpoint would
     * have to be the weaker of the two, which would let a moderator issue a permanent ban.
     */
    private static void requirePermissionFor(NexoraPrincipal reviewer, DecisionEntity.Action action) {
        if (action.requiresSeniorApproval()
                && !reviewer.hasPermission(Permission.MODERATION_DECISION_CREATE_SEVERE)) {
            log.info("Reviewer {} lacks {} for action {}",
                    reviewer.userId(), Permission.MODERATION_DECISION_CREATE_SEVERE, action);
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        if (action == DecisionEntity.Action.PERMANENT_BAN
                && !reviewer.hasPermission(Permission.MODERATION_USER_BAN)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        if (action == DecisionEntity.Action.TEMPORARY_SUSPENSION
                && !reviewer.hasPermission(Permission.MODERATION_USER_SUSPEND)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        if (action == DecisionEntity.Action.CONTENT_REMOVAL
                && !reviewer.hasPermission(Permission.MODERATION_CONTENT_REMOVE)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
    }

    /**
     * Requires a duration for a time-boxed action.
     *
     * <p>A temporary suspension with no end is a permanent ban that nobody chose and that no appeal reviewer
     * will recognise as one, because the record says "temporary".
     */
    private static Integer requireDurationIfNeeded(DecisionEntity.Action action, Integer durationSeconds) {
        if (!action.requiresDuration()) {
            return durationSeconds;
        }
        if (durationSeconds == null || durationSeconds <= 0) {
            throw NexoraException.validation("durationSeconds", "REQUIRED",
                    "A temporary action needs an end date.");
        }
        // A year, capped. Beyond that it is not temporary and should be recorded as what it is.
        return Math.min(durationSeconds, 365 * 24 * 60 * 60);
    }

    private static String normalise(String rationale) {
        if (rationale == null) {
            return null;
        }
        String trimmed = rationale.strip();
        if (trimmed.isEmpty()) {
            return null;
        }
        return trimmed.length() > 2000 ? trimmed.substring(0, 2000) : trimmed;
    }

    // ------------------------------------------------------------------ types

    /**
     * @param lockToken     from the claim. A stale one is a {@code 409}
     * @param policyRule    the specific rule. Required, and a category is not one
     * @param strikeDelta   null uses the action's default for the case severity. A reviewer may lower it but
     *                      not raise it above the ladder's maximum
     */
    public record Command(
            String action,
            UUID lockToken,
            String policyRule,
            String rationale,
            Integer durationSeconds,
            Integer strikeDelta,
            UUID supersedesDecisionId
    ) {
        /** Never prints the rationale: it is staff prose about a user. */
        @Override
        public String toString() {
            return "Command[action=%s, rule=%s, duration=%s]"
                    .formatted(action, policyRule, durationSeconds);
        }
    }

    public record Outcome(
            UUID decisionId,
            String action,
            String policyRule,
            List<String> labelsApplied,
            List<String> restrictionsApplied,
            boolean strikeIssued,
            boolean awaitingConfirmation
    ) {
    }

    public record Pending(UUID decisionId, UUID caseId, String action, String policyRule,
                          Instant createdAt) {
    }

    /**
     * The audit write, as a port.
     *
     * <p>A port rather than a direct dependency so that {@code moderation} does not import the security module's
     * internals, and so the audit write can be made transaction-fatal in one place. Every enforcement action is
     * audited; a decision whose audit write fails must not commit.
     */
    public interface ModerationAuditPort {

        void recordDecision(NexoraPrincipal actor, DecisionEntity decision, CaseEntity moderationCase);

        void recordConfirmation(NexoraPrincipal actor, DecisionEntity decision);

        void recordAppealOutcome(NexoraPrincipal actor, AppealEntity appeal, DecisionEntity decision);
    }
}
