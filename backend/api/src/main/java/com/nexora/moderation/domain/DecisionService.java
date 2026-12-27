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
import java.util.Set;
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
 * {@link EnforcementService#apply} runs in the same transaction as the decision that caused it. Enforcing
 * afterwards would mean a crash in between leaves a decision on the record with no effect — which everybody
 * involved experiences as the moderator having done nothing, and which no metric would show.
 *
 * <h2>…except for the two actions that need a second person, where it commits with the approval instead</h2>
 * {@code PERMANENT_BAN} and {@code LAW_ENFORCEMENT_REFERRAL} are irreversible from the user's side whatever the
 * appeal process nominally allows, so {@link DecisionEntity.Action#requiresSeniorApproval()} defers their
 * enforcement to {@link #confirm}. The decision row is written at decide time; the consequence happens when a
 * second senior reviewer approves it, in that transaction.
 *
 * <p>This was the gap. Enforcement used to run unconditionally and the response merely reported that approval
 * was required, so a single reviewer's permanent ban took effect immediately and the second approver was
 * agreeing with something already done. The control existed as a record and not as a condition.
 *
 * <p>Two consequences worth stating plainly. There is <b>no safety gap</b> while a ban waits: containment
 * already withholds the content of an immediate-escalation case before any review, and every lesser action —
 * removal, reach restriction, feature restriction, temporary suspension — still applies at decide time.
 * And a decision can now sit unenforced indefinitely if nobody approves it; {@link #awaitingConfirmation} is the
 * queue that makes that visible, and there is deliberately no auto-approval timeout, because a two-person
 * control with a timeout is a one-person control with a delay.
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
    private final com.nexora.moderation.api.CommunityQuarantineCapability quarantine;
    private final com.nexora.communities.api.CommunityAccess communities;
    private final com.nexora.identity.api.CurrentRoleAuthority currentRoles;
    private final CaseService.WellbeingOptOutRepositoryPort wellbeing;

    public DecisionService(CaseRepository cases,
                           DecisionRepository decisions,
                           EnforcementService enforcement,
                           ModerationAuditPort audit,
                           Clock clock,
                           com.nexora.moderation.api.CommunityQuarantineCapability quarantine,
                           com.nexora.communities.api.CommunityAccess communities,
                           com.nexora.identity.api.CurrentRoleAuthority currentRoles,
                           CaseService.WellbeingOptOutRepositoryPort wellbeing) {
        this.cases = cases;
        this.decisions = decisions;
        this.enforcement = enforcement;
        this.audit = audit;
        this.clock = clock;
        this.quarantine = quarantine;
        this.communities = communities;
        this.currentRoles = currentRoles;
        this.wellbeing = wellbeing;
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
        // Match preference mutation and claim lock order. A stale held case is not authority
        // to continue review after this reviewer has opted out of any attached report category.
        wellbeing.lockReviewer(reviewer.userId());
        CaseEntity moderationCase = cases.findByIdForUpdate(caseId)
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

        // A valid claim is not authorization forever: a reviewer's role can change while the claim is open.
        CaseService.requireCurrentQueueAccess(reviewer, moderationCase.getQueueName());

        // Recheck independence under the case row lock even though the queue excludes these conflicts.
        // Legacy assignments or a report filed after allocation must not authorize an interested reviewer.
        // The repository returns only a boolean for this caller, never other reporters' identities.
        if (reviewer.userId().equals(moderationCase.getSubjectUserId())
                || cases.hasReporterConflict(caseId, reviewer.userId())) {
            log.info("Reviewer {} refused case {} because of a conflict of interest", reviewer.userId(), caseId);
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }

        requireCurrentWellbeingScope(reviewer, moderationCase);

        DecisionEntity.Action action = parseAction(command.action());
        String policyRule = requirePolicyRule(command.policyRule());
        requirePermissionFor(reviewer, action);
        boolean communityQuarantine = action == DecisionEntity.Action.COMMUNITY_QUARANTINE;
        if (communityQuarantine) {
            requireQuarantineIssue(reviewer, moderationCase, command.durationSeconds(), command.strikeDelta(),
                    command.ownerExplanation(), command.ownerRemediation());
            requireCurrentQuarantineRoles(List.of(reviewer.userId()));
        } else {
            if (command.ownerExplanation() != null || command.ownerRemediation() != null) {
                throw NexoraException.validation("ownerExplanation", "UNSUPPORTED",
                        "These fields belong to a community quarantine decision only.");
            }
            EnforcementService.requireSupportedTargetAction(action, moderationCase.getTargetType());
        }
        Integer durationSeconds = requireDurationIfNeeded(action, command.durationSeconds());

        int strikeDelta = command.strikeDelta() == null
                ? action.defaultStrikeWeight(moderationCase.getSeverity())
                : Math.max(0, Math.min(4, command.strikeDelta()));

        UUID supersedesDecisionId = command.supersedesDecisionId();
        List<DecisionEntity> corrections = decisions.findPendingAppealCorrections(caseId);
        if (corrections.size() > 1) {
            // Do not guess which legacy appeal a new decision should correct.
            throw new NexoraException(ErrorCode.CONFLICT,
                    "This case has multiple unresolved appeal corrections. Resolve the history before deciding.");
        }
        if (corrections.isEmpty() && supersedesDecisionId != null) {
            throw NexoraException.validation("supersedesDecisionId", "MISMATCH",
                    "There is no unresolved appeal correction for this case.");
        }
        if (!corrections.isEmpty()) {
            DecisionEntity original = corrections.getFirst();
            if (reviewer.userId().equals(original.getDecidedBy())) {
                throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
            }
            if (supersedesDecisionId != null && !supersedesDecisionId.equals(original.getId())) {
                throw NexoraException.validation("supersedesDecisionId", "MISMATCH",
                        "The decision must replace the original decision modified on appeal.");
            }
            supersedesDecisionId = original.getId();
            // §7 orders the action ladder; §9.3 requires a lesser rung and never increased strike weight.
            if (action.ordinal() >= original.getAction().ordinal()) {
                throw NexoraException.validation("action", "APPEAL_REDUCTION_REQUIRED",
                        "An appeal correction must use a lower action than the original decision.");
            }
            int maximumStrike = Math.min(original.getStrikeDelta(),
                    action.defaultStrikeWeight(moderationCase.getSeverity()));
            if (command.strikeDelta() != null && strikeDelta > maximumStrike) {
                throw NexoraException.validation("strikeDelta", "APPEAL_REDUCTION_REQUIRED",
                        "An appeal correction cannot increase the strike weight or exceed the lower action's weight.");
            }
            strikeDelta = Math.min(strikeDelta, maximumStrike);

            // Duration is measured from when enforcement is applied. Starting a new timed action with
            // the original duration after weeks of review would extend the original penalty. Never
            // restart the clock, and never introduce an indefinite timed restriction in its place.
            if (original.getDurationSeconds() != null && original.getDurationSeconds() > 0
                    && (action.requiresDuration() || action == DecisionEntity.Action.CONTENT_REACH_LIMIT)) {
                Instant originalEnd = original.getCreatedAt().plusSeconds(original.getDurationSeconds());
                if (durationSeconds == null || durationSeconds <= 0
                        || now.plusSeconds(durationSeconds).isAfter(originalEnd)) {
                    throw NexoraException.validation("durationSeconds", "APPEAL_REDUCTION_REQUIRED",
                            "The replacement restriction must end no later than the original restriction.");
                }
            }
        }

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
                supersedesDecisionId,
                now);
        if (communityQuarantine) {
            decision.markCommunityQuarantineV1(command.ownerExplanation().strip(), command.ownerRemediation().strip());
        }
        decisions.save(decision);

        // The two-person control, enforced rather than recorded.
        //
        // This used to apply enforcement unconditionally and then report requiresSeniorApproval() in the
        // response, which made the control decorative: one senior moderator permanently banned an account, the
        // ban took effect immediately, and the "second approver" was somebody agreeing afterwards with something
        // already done. Nothing in the flow could refuse.
        //
        // So for the two actions that are irreversible from the user's side, the decision is recorded and the
        // consequence waits for confirm(). There is no safety gap in the interval: containment already withholds
        // the content of an immediate-escalation case before review, and every lesser action — removal, reach
        // restriction, suspension — still applies at once. What waits is only the permanent, unappealable part.
        boolean deferred = decision.requiresConfirmation();
        EnforcementService.Applied applied = deferred
                ? null
                : enforcement.apply(decision, moderationCase.getReason(), moderationCase);

        moderationCase.markDecided(now);
        cases.save(moderationCase);

        // Audited in the same transaction. An enforcement action whose audit write failed must not commit —
        // that is the difference between an audit trail and a best-effort log.
        audit.recordDecision(reviewer, decision, moderationCase);

        if (deferred) {
            log.info("Case {} decided by {} as {} citing {}; enforcement DEFERRED pending a second approver",
                    caseId, reviewer.userId(), action, policyRule);
            return new Outcome(
                    decision.getId(),
                    action.name(),
                    policyRule,
                    // Empty, and the flag below is what says why. Reporting the labels this action *would*
                    // apply would be describing something that has not happened.
                    List.of(),
                    List.of(),
                    false,
                    true);
        }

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
                false);
    }

    /**
     * Records the second approver on a severe decision <b>and applies it</b>.
     *
     * <h2>This is where a permanent ban actually takes effect</h2>
     * It did not used to be. {@link #decide} applied enforcement immediately and this method only wrote an
     * approval row, so the two-person control was a record of agreement rather than a condition of action — one
     * person could permanently ban an account and the second signature changed nothing. Moving
     * {@code enforcement.apply} here is what makes the control real: without a second person, the ban does not
     * happen.
     *
     * <p>The confirmer must not be the decider, and must hold a senior role. Both were already here and both
     * matter more now that they gate the consequence rather than a row.
     *
     * <h2>Enforcement runs exactly once</h2>
     * The {@code isConfirmed()} early return is what guarantees it. It was there to make a double-clicked
     * confirmation idempotent, and it now carries more weight: a second call must not apply the enforcement a
     * second time, which for a strike would mean two strikes for one decision. It is checked <em>before</em>
     * anything is applied, and the confirm-and-apply pair commits in one transaction, so a crash mid-way leaves
     * the decision unconfirmed and the whole step repeatable.
     */
    @Transactional
    public void confirm(NexoraPrincipal confirmer, UUID decisionId) {
        requireConfirmationPermission(confirmer);
        // Match preference mutation and claim order. The existing appeal reversal order is
        // decision -> case; acquiring the reviewer's preference lock first introduces no reverse
        // case/decision lock order. There is no appeal or report-intake path holding this lock.
        wellbeing.lockReviewer(confirmer.userId());
        DecisionEntity decision = decisions.findByIdForUpdate(decisionId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        if (confirmer.userId().equals(decision.getDecidedBy())
                || confirmer.userId().equals(decision.getSubjectUserId())) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        // No unlocked entity read here: report attachment and appeal correction use the same
        // case row lock. Once obtained, no new secondary reason can join before confirmation.
        CaseEntity moderationCase = cases.findByIdForUpdate(decision.getCaseId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.CASE_NOT_FOUND));
        boolean quarantineDecision = decision.isCommunityQuarantineV1();
        Role currentRole;
        if (quarantineDecision) {
            requireQuarantineAuthority(confirmer);
            // Retain the quarantine path's sorted pair identity locks. Do not pre-lock the
            // confirmer alone, which could invert the issuer/confirmer lock order.
            currentRole = Role.TRUST_SAFETY_ADMIN;
        } else {
            currentRole = currentConfirmationRole(confirmer, true);
        }
        requireConfirmationCaseScope(confirmer, moderationCase, currentRole);

        // A successful appeal is terminal even if the confirmation queue was already open in a browser.
        if (decision.isReversed()) {
            throw new NexoraException(ErrorCode.CONFLICT, "This decision was reversed on appeal.");
        }
        if (!quarantineDecision) {
            EnforcementService.requireSupportedTargetAction(decision.getAction(), moderationCase.getTargetType());
        }
        if (!decision.requiresConfirmation()) {
            throw new NexoraException(ErrorCode.CONFLICT, "This decision does not require confirmation.");
        }
        if (decision.isConfirmed()) {
            if (quarantineDecision) {
                requireCurrentQuarantineRoles(List.of(confirmer.userId()));
            }
            // The authorized independent reviewer may still receive the existing idempotent
            // receipt; no enforcement, second strike, or audit record is applied again.
            return;
        }

        if (quarantineDecision) {
            requireQuarantineIssue(confirmer, moderationCase, decision.getDurationSeconds(), decision.getStrikeDelta(),
                    decision.getQuarantineOwnerExplanation(), decision.getQuarantineOwnerRemediation());
            requireCurrentQuarantineRoles(List.of(decision.getDecidedBy(), confirmer.userId()));
        } else if (!currentRoles.hasCurrentRole(confirmer.userId(), currentRole)) {
            // A time-boxed grant can expire after the lock was obtained.
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }

        Instant confirmedAt = clock.instant();
        if (decision.isCommunityQuarantineV1()) {
            confirmedAt = confirmedAt.truncatedTo(java.time.temporal.ChronoUnit.MICROS);
        }
        decision.confirm(confirmer.userId(), confirmedAt);
        decisions.save(decision);
        EnforcementService.Applied applied =
                enforcement.apply(decision, moderationCase.getReason(), moderationCase);

        audit.recordConfirmation(confirmer, decision);

        log.info("Decision {} confirmed by {} and applied (strike={}, labels={}, restrictions={})",
                decisionId, confirmer.userId(), applied.strikeId() != null,
                applied.labels(), applied.restrictions());
    }

    private static void requireConfirmationPermission(NexoraPrincipal reviewer) {
        if (!reviewer.hasPermission(Permission.MODERATION_DECISION_CREATE_SEVERE)
                || (!reviewer.hasRole(Role.SENIOR_MODERATOR) && !reviewer.hasRole(Role.TRUST_SAFETY_ADMIN))) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
    }

    /** Highest role shared by the authenticated principal and the authoritative active primary grant. */
    private Role currentConfirmationRole(NexoraPrincipal reviewer, boolean lock) {
        for (Role role : List.of(Role.TRUST_SAFETY_ADMIN, Role.SENIOR_MODERATOR)) {
            if (reviewer.hasRole(role)
                    && (lock ? currentRoles.lockCurrentRole(reviewer.userId(), role)
                             : currentRoles.hasCurrentRole(reviewer.userId(), role))) {
                return role;
            }
        }
        throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
    }

    private Set<String> excludedReviewReasons(NexoraPrincipal reviewer) {
        Set<String> excluded = new java.util.HashSet<>(wellbeing.activeCategoriesFor(reviewer.userId(), clock.instant()));
        excluded.add("__NONE__");
        return excluded;
    }

    private void requireConfirmationCaseScope(NexoraPrincipal reviewer, CaseEntity moderationCase, Role currentRole) {
        if (CaseService.queuesDeniedToRoles(Set.of(currentRole)).contains(moderationCase.getQueueName())
                || reviewer.userId().equals(moderationCase.getSubjectUserId())
                || cases.hasReporterConflict(moderationCase.getId(), reviewer.userId())) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        requireCurrentWellbeingScope(reviewer, moderationCase);
    }

    /** Whole-case current preference, evaluated while both reviewer and case locks are held. */
    private void requireCurrentWellbeingScope(NexoraPrincipal reviewer, CaseEntity moderationCase) {
        Set<String> excluded = excludedReviewReasons(reviewer);
        if (excluded.contains(moderationCase.getReason().name())
                || (excluded.size() > 1 && cases.hasOptedOutReport(moderationCase.getId(), excluded))) {
            throw NexoraException.notFound(ErrorCode.CASE_NOT_FOUND);
        }
    }

    private static boolean hasQuarantineAuthority(NexoraPrincipal actor) {
        return actor.accountState().canWrite() && actor.hasRole(Role.TRUST_SAFETY_ADMIN)
                && actor.permissions().contains(Permission.COMMUNITIES_COMMUNITY_QUARANTINE_ANY)
                && actor.hasPermission(Permission.MODERATION_DECISION_CREATE_SEVERE);
    }

    private void requireQuarantineAuthority(NexoraPrincipal actor) {
        if (!hasQuarantineAuthority(actor)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
    }

    private void requireCurrentQuarantineRoles(List<UUID> actors) {
        List<UUID> sorted = actors.stream().distinct().sorted().toList();
        for (UUID actor : sorted) {
            if (!currentRoles.lockCurrentRole(actor, Role.TRUST_SAFETY_ADMIN)) {
                throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
            }
        }
        // An issuer's time-boxed grant may have expired while waiting for the second lock.
        for (UUID actor : sorted) {
            if (!currentRoles.hasCurrentRole(actor, Role.TRUST_SAFETY_ADMIN)) {
                throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
            }
        }
    }

    private void requireQuarantineIssue(NexoraPrincipal actor, CaseEntity moderationCase,
                                        Integer duration, Integer strikes,
                                        String ownerExplanation, String ownerRemediation) {
        if (!quarantine.available()) {
            throw NexoraException.notImplemented("community quarantine");
        }
        requireQuarantineAuthority(actor);
        if (!"COMMUNITY".equals(moderationCase.getTargetType()) || moderationCase.getTargetId() == null
                || moderationCase.getSubjectUserId() == null
                || moderationCase.getReason() == com.nexora.moderation.api.ReportReason.LEGAL_REMOVAL_REQUEST) {
            throw NexoraException.validation("action", "UNSUPPORTED_TARGET", "Choose an appealable community case.");
        }
        if (!(Integer.valueOf(86400).equals(duration) || Integer.valueOf(604800).equals(duration))) {
            throw NexoraException.validation("durationSeconds", "UNSUPPORTED", "Choose 24 hours or 7 days.");
        }
        if (strikes != null && strikes != 0) {
            throw NexoraException.validation("strikeDelta", "UNSUPPORTED", "Community quarantine carries no account strike.");
        }
        requireOwnerText(ownerExplanation, DecisionEntity.OWNER_EXPLANATION_MAX, "ownerExplanation");
        requireOwnerText(ownerRemediation, DecisionEntity.OWNER_REMEDIATION_MAX, "ownerRemediation");
        var community = communities.summary(moderationCase.getTargetId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND));
        if (!moderationCase.getSubjectUserId().equals(community.ownerId())) {
            throw new NexoraException(ErrorCode.CONFLICT, "The community owner has changed. Review the case again.");
        }
    }

    private static void requireOwnerText(String value, int max, String field) {
        if (value == null || !DecisionEntity.validOwnerText(value.strip(), max) || value.length() > max) {
            throw NexoraException.validation(field, "REQUIRED",
                    "Provide the community owner with a clear, recipient-facing explanation and remediation path.");
        }
    }

    /** Severe decisions still waiting for a second approver. */
    @Transactional
    public List<Pending> awaitingConfirmation(NexoraPrincipal reviewer, int limit) {
        requireConfirmationPermission(reviewer);
        // Primary rather than potentially lagged read replica. Only an active current role shared
        // by this principal and the authoritative grant can expose pending independent review.
        Role role = currentConfirmationRole(reviewer, false);
        boolean allowCommunity = role == Role.TRUST_SAFETY_ADMIN && hasQuarantineAuthority(reviewer);
        return decisions.findAwaitingConfirmation(allowCommunity, reviewer.userId(),
                CaseService.queuesDeniedToRoles(Set.of(role)), excludedReviewReasons(reviewer),
                Limit.of(Math.max(1, Math.min(limit, 100)))).stream()
                .map(decision -> new Pending(
                        decision.getId(),
                        decision.getCaseId(),
                        decision.getAction().name(),
                        decision.getPolicyRule(),
                        decision.getCreatedAt(),
                        decision.isCommunityQuarantineV1() ? decision.getDurationSeconds() : null,
                        decision.isCommunityQuarantineV1() ? decision.getQuarantineOwnerExplanation() : null,
                        decision.isCommunityQuarantineV1() ? decision.getQuarantineOwnerRemediation() : null))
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
            UUID supersedesDecisionId,
            String ownerExplanation,
            String ownerRemediation
    ) {
        /** Existing non-quarantine callers do not supply owner-facing text. */
        public Command(String action, UUID lockToken, String policyRule, String rationale,
                       Integer durationSeconds, Integer strikeDelta, UUID supersedesDecisionId) {
            this(action, lockToken, policyRule, rationale, durationSeconds, strikeDelta, supersedesDecisionId, null, null);
        }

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
                          Instant createdAt, Integer durationSeconds,
                          String ownerExplanation, String ownerRemediation) {
        @Override public String toString() {
            return "Pending[decisionId=" + decisionId + ", action=" + action + ", createdAt=" + createdAt + "]";
        }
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
