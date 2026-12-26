package com.nexora.moderation.domain;

import com.nexora.moderation.api.ContentSafety;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.moderation.infrastructure.EnforcementRepository;
import com.nexora.moderation.infrastructure.RestrictionRepository;
import com.nexora.moderation.infrastructure.SafetyLabelRepository;
import com.nexora.moderation.infrastructure.StrikeRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Applies and lifts enforcement: labels, restrictions, strikes and notices.
 *
 * <p>Also the implementation of both of the module's outward ports. {@link ContentSafety} is what the visibility
 * evaluator asks; {@link RestrictionCheck} is what the write paths ask. Both are here rather than in separate
 * classes because they read the same two tables and a change to what a label means has to change both answers
 * at once.
 *
 * <h2>Both ports fail closed, in opposite directions</h2>
 * {@link #labelsFor} treats a lookup failure as "labelled and hidden": a moderation outage must not un-remove
 * every removed post. {@link #requireNotRestricted} treats a lookup failure as "restricted": an outage must not
 * let a suspended harasser post. Neither is the cautious default in general — read budgets fail open, on
 * purpose — but for these two the cost of being wrong is asymmetric enough to decide it.
 *
 * <h2>Enforcement is idempotent per decision</h2>
 * Applying the same decision twice produces one strike, one restriction per capability, and one label. That
 * matters because the decision path can be retried, and a double-applied suspension is a person serving twice
 * the penalty somebody chose.
 */
@Service
public class EnforcementService implements ContentSafety, RestrictionCheck,
        com.nexora.moderation.api.ReachLimits {

    private static final Logger log = LoggerFactory.getLogger(EnforcementService.class);

    /**
     * Which capabilities each account-level action takes away.
     *
     * <p>A feature restriction removes the ability to <em>produce</em>, not to read. A suspension removes
     * everything, and is separately reflected in the account state so the person is signed out rather than
     * left clicking buttons that fail.
     */
    private static List<RestrictionEntity.Capability> capabilitiesFor(DecisionEntity.Action action) {
        return switch (action) {
            case FEATURE_RESTRICTION -> List.of(
                    RestrictionEntity.Capability.POST,
                    RestrictionEntity.Capability.COMMENT,
                    RestrictionEntity.Capability.STORY);
            case TEMPORARY_SUSPENSION, PERMANENT_BAN, CLUSTER_ENFORCEMENT -> List.of(
                    RestrictionEntity.Capability.POST,
                    RestrictionEntity.Capability.COMMENT,
                    RestrictionEntity.Capability.MESSAGE,
                    RestrictionEntity.Capability.STORY,
                    RestrictionEntity.Capability.REACT,
                    RestrictionEntity.Capability.FOLLOW,
                    RestrictionEntity.Capability.COMMUNITY_CREATE);
            default -> List.of();
        };
    }

    private final SafetyLabelRepository labels;
    private final RestrictionRepository restrictions;
    private final StrikeRepository strikes;
    private final EnforcementRepository enforcements;
    /**
     * Carries the notice to the subject.
     *
     * <p>{@code moderation_enforcement} has always been written and nothing ever read it to anybody, so
     * enforcement was silent: content vanished, strikes accumulated, features stopped working, and the account
     * it happened to was told nothing. The appeal window opened without anybody being told it had.
     */
    private final com.nexora.platform.event.DomainEventPublisher events;
    private final Clock clock;
    private final com.nexora.communities.api.CommunityQuarantine quarantine;
    private final com.nexora.moderation.api.CommunityQuarantineCapability quarantineCapability;
    private final com.nexora.moderation.infrastructure.CaseRepository cases;
    /**
     * {@code CONTENT_REACH_LIMIT}, keyed by content. The enforcement used to leave nothing behind but a
     * {@code moderation_decision} row, so no feed could look it up and the action had no effect on anything.
     */
    private final com.nexora.moderation.infrastructure.ReachLimitRepository reachLimits;

    private final org.springframework.beans.factory.ObjectProvider<
            com.nexora.platform.security.signal.SecuritySignals> signals;

    public EnforcementService(SafetyLabelRepository labels,
                              RestrictionRepository restrictions,
                              StrikeRepository strikes,
                              EnforcementRepository enforcements,
                              com.nexora.platform.event.DomainEventPublisher events,
                              Clock clock,
                              com.nexora.moderation.infrastructure.ReachLimitRepository reachLimits,
                              org.springframework.beans.factory.ObjectProvider<
                                      com.nexora.platform.security.signal.SecuritySignals> signals,
                              com.nexora.communities.api.CommunityQuarantine quarantine,
                              com.nexora.moderation.api.CommunityQuarantineCapability quarantineCapability,
                              com.nexora.moderation.infrastructure.CaseRepository cases) {
        this.signals = signals;
        this.reachLimits = reachLimits;
        this.labels = labels;
        this.restrictions = restrictions;
        this.strikes = strikes;
        this.enforcements = enforcements;
        this.events = events;
        this.clock = clock;
        this.quarantine = quarantine;
        this.quarantineCapability = quarantineCapability;
        this.cases = cases;
    }

    /**
     * Refuse an action that the current product cannot enforce. It is worse to record an applied decision
     * and notify its subject while leaving the actual community/page unchanged than to leave the case open
     * for a supported, truthful outcome. A community reach limit already has a recommendation consumer;
     * a page reach limit, and labels/removals on either container itself, do not.
     */
    static void requireSupportedTargetAction(DecisionEntity.Action action, String targetType) {
        if (action == DecisionEntity.Action.COMMUNITY_QUARANTINE
                || action == DecisionEntity.Action.COMMUNITY_REMOVAL) {
            throw NexoraException.notImplemented("community enforcement");
        }
        boolean page = "PAGE".equals(targetType);
        boolean community = "COMMUNITY".equals(targetType);
        if (page || community) {
            boolean unsupported = switch (action) {
                case CONTENT_LABEL_SENSITIVE, CONTENT_LABEL_AGE_RESTRICTED, CONTENT_REMOVAL, GEO_RESTRICTION -> true;
                case CONTENT_REACH_LIMIT -> page;
                default -> false;
            };
            if (unsupported) {
                throw NexoraException.notImplemented("container content enforcement");
            }
        }
    }

    // ------------------------------------------------------------------ applying

    /**
     * Applies a decision's consequences.
     *
     * <p>Runs in the caller's transaction, so a decision and its enforcement commit together. The alternative —
     * enforcing after the decision commits — means a crash in between leaves a decision on the record with no
     * effect, which reads to everybody involved as the moderator having done nothing.
     *
     * @return a summary of what was applied, for the audit line and the reviewer's confirmation
     */
    @Transactional
    public Applied apply(DecisionEntity decision, ReportReason reason, CaseEntity moderationCase) {
        Instant now = decision.isCommunityQuarantineV1() && decision.isConfirmed()
                ? decision.getConfirmedAt() : clock.instant();
        DecisionEntity.Action action = decision.getAction();
        // Backstop for every caller, including a stale decision reaching enforcement.
        if (decision.isCommunityQuarantineV1()) {
            if (!quarantineCapability.available()) {
                throw NexoraException.notImplemented("community quarantine");
            }
            if (!decision.hasCompleteQuarantineOwnerNotice() || !decision.isConfirmed() || decision.isReversed()
                    || decision.getConfirmedBy() == null || decision.getConfirmedBy().equals(decision.getDecidedBy())
                    || decision.getConfirmedBy().equals(decision.getSubjectUserId())
                    || !decision.getCaseId().equals(moderationCase.getId())
                    || !"COMMUNITY".equals(moderationCase.getTargetType())
                    || !decision.getSubjectUserId().equals(moderationCase.getSubjectUserId())
                    || moderationCase.getReason() == ReportReason.LEGAL_REMOVAL_REQUEST) {
                throw NexoraException.conflict(ErrorCode.CONFLICT);
            }
            // The exact confirmation time defines the duration, including the persisted receipt and notice.
            boolean applied = quarantine.apply(moderationCase.getTargetId(), decision.getSubjectUserId(),
                    moderationCase.getId(), decision.getId(), now, now.plusSeconds(decision.getDurationSeconds()),
                    com.nexora.communities.api.CommunityQuarantine.PublicReasonCode.valueOf(reason.name()));
            if (!applied) {
                throw new NexoraException(ErrorCode.CONFLICT, "This quarantine was already applied.");
            }
        } else {
            requireSupportedTargetAction(action, moderationCase.getTargetType());
        }

        List<String> appliedLabels = new ArrayList<>();
        List<String> appliedRestrictions = new ArrayList<>();
        UUID strikeId = null;

        // --- content ---------------------------------------------------------------------------
        if (action.isContentAction() && moderationCase.getTargetType() != null) {
            labelFor(action).ifPresent(labelType -> {
                applyLabel(
                        moderationCase.getTargetType(),
                        moderationCase.getTargetId(),
                        labelType,
                        decision.getPolicyRule(),
                        moderationCase.getId(),
                        decision.getDecidedBy(),
                        now);
                appliedLabels.add(labelType.name());
            });
        }

        // A reach limit, keyed by the content so distribution surfaces can find it. It also lifts pre-review
        // containment, like NO_ACTION does and for the same reason: the reviewer decided the content stays up —
        // limited in reach, not hidden — and a PENDING_REVIEW label left in place would keep it hidden from
        // everybody for ever, which is a removal nobody decided on.
        if (action == DecisionEntity.Action.CONTENT_REACH_LIMIT && moderationCase.getTargetType() != null) {
            if (applyReachLimit(moderationCase.getTargetType(), moderationCase.getTargetId(), decision,
                    moderationCase.getId(), expiryFor(action, decision.getDurationSeconds(), now), now)) {
                appliedLabels.add("REACH_LIMIT");
            }
            liftContainment(moderationCase.getTargetType(), moderationCase.getTargetId(),
                    decision.getDecidedBy(), now);
        }

        // Containment that was applied before review must be resolved either way. A NO_ACTION decision on a
        // contained post has to LIFT the containment — otherwise a false report on a severity-5 category
        // hides somebody's content permanently and the decision that cleared them changes nothing.
        if (!action.isContentAction() && moderationCase.getTargetType() != null) {
            liftContainment(moderationCase.getTargetType(), moderationCase.getTargetId(),
                    decision.getDecidedBy(), now);
        }

        // --- account restrictions --------------------------------------------------------------
        UUID subjectId = decision.getSubjectUserId();
        if (subjectId != null && action.isAccountAction()) {
            Instant expiresAt = expiryFor(action, decision.getDurationSeconds(), now);

            for (RestrictionEntity.Capability capability : capabilitiesFor(action)) {
                if (restrictions.isRestricted(subjectId, capability.name(), now)) {
                    // Already restricted. Not extended: a second decision should not silently lengthen an
                    // existing penalty, because nobody chose the combined duration.
                    continue;
                }
                restrictions.save(new RestrictionEntity(
                        Uuid7.generate(), subjectId, capability, decision.getId(), now, expiresAt));
                appliedRestrictions.add(capability.name());
            }
        }

        // --- the strike ------------------------------------------------------------------------
        // Gated on the strike delta alone, NOT on isAccountAction(). That distinction was wrong in the first
        // version of this method and the smoke suite caught it: CONTENT_REMOVAL is a content action, so a
        // removal declared a default strike weight of 1 and then issued nothing. The ladder said a removal
        // costs a strike, the enforcement did not, and the account's history was silently clean — which also
        // meant a repeat offender never accumulated anything for a reviewer to see.
        //
        // The delta is what decides. Actions that should carry no strike return 0 from
        // Action#defaultStrikeWeight — that is where the policy lives, and reading it twice is how the two
        // disagreed.
        if (subjectId != null && decision.getStrikeDelta() > 0
                && strikes.findByDecision(decision.getId()).isEmpty()) {
            StrikeEntity strike = StrikeEntity.issue(
                    Uuid7.generate(),
                    subjectId,
                    decision.getId(),
                    moderationCase.getSeverity(),
                    decision.getStrikeDelta(),
                    now);
            strikes.save(strike);
            strikeId = strike.getId();
        }

        // --- the notice ------------------------------------------------------------------------
        // Written for every action including NO_ACTION and EDUCATIONAL_NOTICE, because "we looked and found
        // nothing" is worth telling somebody who has been reported, and an educational notice is the entire
        // point of that rung.
        EnforcementEntity enforcement = null;
        if (subjectId != null && action != DecisionEntity.Action.NO_ACTION) {
            enforcement = new EnforcementEntity(
                    Uuid7.generate(),
                    subjectId,
                    decision.getId(),
                    action,
                    reason,
                    decision.getPolicyRule(),
                    expiryFor(action, decision.getDurationSeconds(), now),
                    isAppealable(action, moderationCase),
                    now);
            if (decision.isCommunityQuarantineV1()) {
                enforcement.attachCommunityQuarantineNotice(moderationCase.getTargetId(),
                        decision.getQuarantineOwnerExplanation(), decision.getQuarantineOwnerRemediation());
            }
            enforcements.save(enforcement);

            // Published under exactly the condition that produced the row above, and inside the same
            // transaction. Those two properties are what stop the two halves disagreeing: a notice with no
            // record, or — the one that wasted the whole appeal mechanism — a record nobody was told about.
            //
            // Not published for NO_ACTION. That is a deliberate asymmetry with the row, which is also absent:
            // telling somebody "you were reported and we found nothing" hands them the information that
            // somebody reported them, which on a harassment report is a thing the reporter needs kept from
            // them. The reporter sees the outcome on their own report; the subject sees nothing, which is the
            // correct end state for a report that found nothing.
            events.publish(new com.nexora.moderation.api.ModerationEvents.EnforcementApplied(
                    null,
                    subjectId,
                    enforcement.getId(),
                    decision.getId(),
                    action.name(),
                    decision.getPolicyRule(),
                    enforcement.getExpiresAt(),
                    enforcement.isAppealable(),
                    strikeId != null,
                    moderationCase.getTargetType(),
                    moderationCase.getTargetId(),
                    now));
        }

        // The review surface's record that a report against this account was upheld. Scoring reads strikes and
        // decisions from AccountStanding instead (the weight for REPORT_UPHELD is 0), because an appeal can reverse
        // both and a signal row cannot know that it happened.
        if (subjectId != null && action != DecisionEntity.Action.NO_ACTION) {
            com.nexora.platform.security.signal.SecuritySignals sink = signals.getIfAvailable();
            if (sink != null) {
                sink.record(com.nexora.platform.security.signal.SecuritySignals.Signal.about(
                        com.nexora.platform.security.signal.SignalType.REPORT_UPHELD, subjectId,
                        Math.min(1.0, 0.2 * Math.max(1, decision.getStrikeDelta())), "moderation-decision",
                        java.util.Map.of("action", action.name(), "strike", Boolean.toString(strikeId != null),
                                "severity", Integer.toString(moderationCase.getSeverity())),
                        "REPORT_UPHELD:" + decision.getId()));
            }
        }

        log.info("Enforcement applied for decision {} (action={}, labels={}, restrictions={}, strike={})",
                decision.getId(), action, appliedLabels, appliedRestrictions, strikeId);

        return new Applied(
                List.copyOf(appliedLabels),
                List.copyOf(appliedRestrictions),
                strikeId,
                enforcement == null ? null : enforcement.getId());
    }

    /**
     * Reverses a decision's consequences, on a successful appeal.
     *
     * <p>Expunges rather than expires the strike, lifts rather than shortens the restriction, and removes the
     * label. The distinction matters: an expired strike says we were right and it aged out, whereas an expunged
     * one says we were wrong. Somebody who successfully appealed should not see a penalty in their own history
     * described as merely spent.
     */
    @Transactional
    public void reverse(DecisionEntity decision, UUID actorId, String note) {
        Instant now = clock.instant();
        UUID quarantineTarget = null;
        if (decision.isCommunityQuarantineV1()) {
            var originalCase = cases.findById(decision.getCaseId())
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.CASE_NOT_FOUND));
            if (!"COMMUNITY".equals(originalCase.getTargetType())) {
                throw NexoraException.conflict(ErrorCode.CONFLICT);
            }
            quarantineTarget = originalCase.getTargetId();
            // Redress is independent of the feature flag and only reverses this exact decision.
            quarantine.reverse(quarantineTarget, originalCase.getId(), decision.getId(), now);
        }

        boolean strikeExpunged = false;
        for (StrikeEntity strike : strikes.findByDecision(decision.getId())) {
            strike.expunge(actorId, note, now);
            strikes.save(strike);
            strikeExpunged = true;
        }

        for (RestrictionEntity restriction : restrictions.findByDecision(decision.getId())) {
            restriction.lift(actorId, now);
            restrictions.save(restriction);
        }

        for (EnforcementEntity enforcement : enforcements.findByDecision(decision.getId())) {
            enforcement.reverse(now);
            enforcements.save(enforcement);
        }

        for (ReachLimitEntity limit : reachLimits.findByDecisionId(decision.getId())) {
            limit.lift(actorId, now);
            reachLimits.save(limit);
        }

        // The lifted label's target rides on EnforcementReversed so search can re-index content it dropped on the
        // removal. A case has one target, so the first lifted label is the target.
        SafetyLabelEntity[] liftedTarget = new SafetyLabelEntity[1];
        labels.findByCase(decision.getCaseId()).stream()
                .filter(SafetyLabelEntity::isActive)
                .forEach(label -> {
                    label.lift(actorId, now);
                    labels.save(label);
                    if (liftedTarget[0] == null) {
                        liftedTarget[0] = label;
                    }
                });

        // The notice people most want, and the one whose absence wastes the whole appeal mechanism: an account
        // restored without anybody being told has, from the owner's side, not been restored.
        //
        // Guarded on there being a subject at all. A content-only decision against a post whose author could not
        // be resolved has nobody to tell, and publishing with a null aggregate id would fail the insert and roll
        // back the reversal — which would make a successful appeal fail because of the notification about it.
        if (decision.getSubjectUserId() != null) {
            events.publish(new com.nexora.moderation.api.ModerationEvents.EnforcementReversed(
                    null,
                    decision.getSubjectUserId(),
                    decision.getId(),
                    decision.getAction().name(),
                    strikeExpunged,
                    quarantineTarget != null ? "COMMUNITY"
                            : liftedTarget[0] == null ? null : liftedTarget[0].getContentType().name(),
                    quarantineTarget != null ? quarantineTarget
                            : liftedTarget[0] == null ? null : liftedTarget[0].getContentId(),
                    now));
        }

        log.info("Enforcement reversed for decision {} by {}", decision.getId(), actorId);
    }

    // ------------------------------------------------------------------ ContentSafety

    @Override
    @Transactional(readOnly = true)
    public Optional<Label> labelFor(ContentType contentType, UUID contentId) {
        try {
            return labels.findActive(contentType.name(), contentId).map(EnforcementService::toLabel);
        } catch (RuntimeException e) {
            // Fail closed: an unreadable label table must not un-hide removed content. Returning a hiding
            // label is the safe wrong answer, and it is loud — the content disappears, which somebody notices,
            // rather than reappearing, which nobody does until it is too late.
            log.error("Safety label lookup failed for {}/{}; treating as hidden", contentType, contentId, e);
            return Optional.of(new Label("PENDING_REVIEW", true, false, false, List.of(),
                    "Temporarily unavailable"));
        }
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Label> labelsFor(ContentType contentType, Collection<UUID> contentIds) {
        if (contentIds == null || contentIds.isEmpty()) {
            return Map.of();
        }
        try {
            Map<UUID, Label> result = new LinkedHashMap<>();
            for (SafetyLabelEntity label : labels.findActiveAmong(contentType.name(), contentIds)) {
                result.put(label.getContentId(), toLabel(label));
            }
            return Map.copyOf(result);
        } catch (RuntimeException e) {
            // Fail closed for the whole page: every item is treated as hidden. Harsh, and the alternative is
            // showing removed content to everybody at once.
            log.error("Batch safety label lookup failed for {} item(s); treating all as hidden",
                    contentIds.size(), e);
            Map<UUID, Label> allHidden = new LinkedHashMap<>();
            Label hidden = new Label("PENDING_REVIEW", true, false, false, List.of(),
                    "Temporarily unavailable");
            contentIds.forEach(id -> allHidden.put(id, hidden));
            return Map.copyOf(allHidden);
        }
    }

    // ------------------------------------------------------------------ ReachLimits

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> limitedAmong(ContentType contentType, Collection<UUID> contentIds) {
        if (contentIds == null || contentIds.isEmpty()) {
            return Set.of();
        }
        try {
            return Set.copyOf(reachLimits.findActiveAmong(contentType.name(), contentIds, clock.instant()));
        } catch (RuntimeException e) {
            // Fail closed, per the port: every item counts as limited. A uniform demotion is harmless to an
            // ordering, and an empty discovery page is the safe wrong answer.
            log.error("Reach-limit lookup failed for {} item(s); treating all as limited", contentIds.size(), e);
            return Set.copyOf(contentIds);
        }
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> activeLimited(ContentType contentType, int limit) {
        int bounded = Math.min(Math.max(limit, 1), 50_000);
        return Set.copyOf(reachLimits.findActiveIds(contentType.name(), clock.instant(),
                org.springframework.data.domain.Limit.of(bounded)));
    }

    /**
     * Records a reach limit on one item. Idempotent per decision: re-applying the same decision adds no second
     * row, because two rows would need two lifts and an appeal would only find one of them to undo.
     *
     * @return true when a row was written
     */
    private boolean applyReachLimit(String targetType, UUID targetId, DecisionEntity decision, UUID caseId,
                                    Instant expiresAt, Instant now) {
        SafetyLabelEntity.ContentType contentType;
        try {
            contentType = SafetyLabelEntity.ContentType.valueOf(targetType);
        } catch (IllegalArgumentException e) {
            log.warn("Cannot reach-limit target type {}; nothing applied", targetType);
            return false;
        }
        boolean already = reachLimits.findByDecisionId(decision.getId()).stream()
                .anyMatch(existing -> existing.getContentId().equals(targetId));
        if (already) {
            return false;
        }
        reachLimits.save(new ReachLimitEntity(Uuid7.generate(), contentType, targetId, decision.getId(), caseId,
                now, expiresAt));
        log.info("Reach limit on {}/{} from decision {} until {}", contentType, targetId, decision.getId(),
                expiresAt == null ? "lifted" : expiresAt);
        return true;
    }

    // ------------------------------------------------------------------ RestrictionCheck

    @Override
    @Transactional(readOnly = true)
    public boolean isRestricted(UUID userId, Capability capability) {
        try {
            return restrictions.isRestricted(userId, capability.name(), clock.instant());
        } catch (RuntimeException e) {
            // Fail closed. A blip must not become a window in which a suspended account can post.
            log.error("Restriction check failed for {} / {}; refusing the action", userId, capability, e);
            return true;
        }
    }

    @Override
    @Transactional(readOnly = true)
    public void requireNotRestricted(UUID userId, Capability capability) {
        Instant now = clock.instant();
        List<RestrictionEntity> active;
        try {
            active = restrictions.findActiveFor(userId, now);
        } catch (RuntimeException e) {
            log.error("Restriction lookup failed for {}; refusing the action", userId, e);
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE,
                    "We can't complete that right now. Please try again shortly.");
        }

        Optional<RestrictionEntity> hit = active.stream()
                .filter(restriction -> restriction.getCapability().name().equals(capability.name()))
                .findFirst();

        if (hit.isEmpty()) {
            return;
        }

        RestrictionEntity restriction = hit.get();
        // The expiry goes in the error metadata so a client can say when it ends. "You can't do that" without a
        // duration is a mystery rather than a penalty, and a mystery is what generates an unanswerable support
        // ticket.
        throw new NexoraException(
                ErrorCode.ACCOUNT_RESTRICTED,
                ErrorCode.ACCOUNT_RESTRICTED.defaultMessage(),
                List.of(),
                restriction.getExpiresAt() == null
                        ? Map.of("capability", capability.name())
                        : Map.of("capability", capability.name(),
                                "expiresAt", restriction.getExpiresAt().toString()),
                null);
    }

    // ------------------------------------------------------------------ account status

    /**
     * What an account holder is told about their own standing.
     *
     * <p>Built from {@link EnforcementEntity} and {@link StrikeEntity} only — never from
     * {@link DecisionEntity}. The reviewer's private rationale and identity live on the decision, and there is
     * no path from this method to them, so they cannot leak into a user-facing response by accident. That is a
     * structural guarantee rather than a review-time discipline.
     */
    @Transactional(readOnly = true)
    public AccountStatus statusFor(UUID userId) {
        Instant now = clock.instant();

        List<StrikeEntity> visible = strikes.findVisibleHistoryFor(userId, Limit.of(20));
        double activeWeight = visible.stream()
                .filter(StrikeEntity::isActive)
                .mapToDouble(strike -> strike.effectiveWeightAt(now))
                .sum();

        List<ActiveRestriction> activeRestrictions = restrictions.findActiveFor(userId, now).stream()
                .map(restriction -> new ActiveRestriction(
                        restriction.getCapability().name(), restriction.getExpiresAt()))
                .toList();

        List<Notice> notices = enforcements.findForUser(userId, Limit.of(20)).stream()
                .filter(enforcement -> !enforcement.isReversed())
                .map(enforcement -> new Notice(
                        enforcement.getId(),
                        enforcement.getAction().name(),
                        enforcement.getReason().name(),
                        enforcement.getPolicyRule(),
                        enforcement.getExpiresAt(),
                        enforcement.isAppealable(),
                        enforcement.getDecisionId(),
                        enforcement.getCreatedAt(),
                        enforcement.getQuarantineCommunityId(),
                        enforcement.getQuarantineOwnerExplanation(),
                        enforcement.getQuarantineOwnerRemediation()))
                .toList();

        return new AccountStatus(
                Math.round(activeWeight * 100.0) / 100.0,
                (int) visible.stream().filter(StrikeEntity::isActive).count(),
                visible.stream()
                        .filter(StrikeEntity::isActive)
                        .map(StrikeEntity::getExpiresAt)
                        .min(Instant::compareTo)
                        .orElse(null),
                activeRestrictions,
                notices,
                activeRestrictions.isEmpty() && notices.isEmpty());
    }

    // ------------------------------------------------------------------ internals

    /**
     * Applies or upgrades a label.
     *
     * <p>Mutates an existing active label rather than inserting alongside it, because the partial unique index
     * permits exactly one active label per item. An insert would need a delete first, and a crash between the
     * two would leave content unlabelled — the one outcome worse than a wrong label.
     */
    private void applyLabel(String targetType, UUID targetId, SafetyLabelEntity.LabelType labelType,
                            String reason, UUID caseId, UUID actorId, Instant now) {
        SafetyLabelEntity.ContentType contentType;
        try {
            contentType = SafetyLabelEntity.ContentType.valueOf(targetType);
        } catch (IllegalArgumentException e) {
            log.warn("Cannot label target type {}; no label applied", targetType);
            return;
        }

        labels.findActive(contentType.name(), targetId).ifPresentOrElse(
                existing -> {
                    existing.changeTypeTo(labelType, reason, actorId);
                    labels.save(existing);
                },
                () -> labels.save(new SafetyLabelEntity(
                        Uuid7.generate(), contentType, targetId, labelType, reason, caseId, actorId, now)));
    }

    /**
     * Lifts pre-review containment.
     *
     * <p>Only {@code PENDING_REVIEW}. A {@code REMOVED} label is the outcome of a decision and must not be
     * cleared by a later, unrelated decision on the same case reaching this branch.
     */
    private void liftContainment(String targetType, UUID targetId, UUID actorId, Instant now) {
        try {
            SafetyLabelEntity.ContentType contentType =
                    SafetyLabelEntity.ContentType.valueOf(targetType);
            labels.findActive(contentType.name(), targetId)
                    .filter(label -> label.getLabelType() == SafetyLabelEntity.LabelType.PENDING_REVIEW)
                    .ifPresent(label -> {
                        label.lift(actorId, now);
                        labels.save(label);
                        log.info("Containment lifted on {}/{} following review", targetType, targetId);
                    });
        } catch (IllegalArgumentException e) {
            // Target type carries no labels. Nothing to lift.
        }
    }

    private static Optional<SafetyLabelEntity.LabelType> labelFor(DecisionEntity.Action action) {
        return switch (action) {
            case CONTENT_LABEL_SENSITIVE -> Optional.of(SafetyLabelEntity.LabelType.SENSITIVE);
            case CONTENT_LABEL_AGE_RESTRICTED -> Optional.of(SafetyLabelEntity.LabelType.AGE_RESTRICTED);
            case CONTENT_REMOVAL -> Optional.of(SafetyLabelEntity.LabelType.REMOVED);
            case GEO_RESTRICTION -> Optional.of(SafetyLabelEntity.LabelType.GEO_BLOCKED);
            // CONTENT_REACH_LIMIT deliberately produces no label. A label would additionally gate the content for
            // viewers who follow the author, which is not what limiting reach means. It writes a
            // moderation_reach_limit row instead (applyReachLimit), which the feed ranker's safety term demotes and
            // the discovery surfaces exclude — see moderation.api.ReachLimits.
            default -> Optional.empty();
        };
    }

    private static Instant expiryFor(DecisionEntity.Action action, Integer durationSeconds, Instant now) {
        if (action == DecisionEntity.Action.PERMANENT_BAN) {
            return null;
        }
        if (durationSeconds == null || durationSeconds <= 0) {
            return null;
        }
        return now.plus(Duration.ofSeconds(durationSeconds));
    }

    /**
     * Whether the notice offers an appeal.
     *
     * <p>Almost everything does. A legal-removal case does not, because the remedy is with the issuing
     * authority rather than with us, and offering an appeal we cannot act on would be worse than saying so.
     */
    private static boolean isAppealable(DecisionEntity.Action action, CaseEntity moderationCase) {
        if (moderationCase.getReason() == ReportReason.LEGAL_REMOVAL_REQUEST) {
            return false;
        }
        return action != DecisionEntity.Action.NO_ACTION;
    }

    private static Label toLabel(SafetyLabelEntity entity) {
        SafetyLabelEntity.LabelType type = entity.getLabelType();
        return new Label(
                type.name(),
                type.hidesContent(),
                type.isInterstitial(),
                type == SafetyLabelEntity.LabelType.AGE_RESTRICTED,
                List.of(),
                entity.getReason());
    }

    // ------------------------------------------------------------------ types

    public record Applied(List<String> labels, List<String> restrictions, UUID strikeId,
                          UUID enforcementId) {
    }

    /**
     * @param inGoodStanding true when there is nothing against the account. Computed rather than left to the
     *                       client to infer from two empty lists, so "you're fine" is a single explicit answer
     */
    public record AccountStatus(
            double activeStrikeWeight,
            int activeStrikes,
            Instant nextStrikeExpiry,
            List<ActiveRestriction> restrictions,
            List<Notice> notices,
            boolean inGoodStanding
    ) {
    }

    public record ActiveRestriction(String capability, Instant expiresAt) {
    }

    /**
     * @param decisionId what an appeal is filed against. Exposed because the user needs it to appeal; nothing
     *                   else about the decision is
     */
    public record Notice(
            UUID enforcementId,
            String action,
            String reason,
            String policyRule,
            Instant expiresAt,
            boolean appealable,
            UUID decisionId,
            Instant createdAt,
            UUID communityId,
            String ownerExplanation,
            String ownerRemediation
    ) {
        @Override public String toString() {
            return "Notice[enforcementId=" + enforcementId + ", action=" + action + ", expiresAt=" + expiresAt + "]";
        }
    }
}
