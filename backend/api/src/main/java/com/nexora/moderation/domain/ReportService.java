package com.nexora.moderation.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.messaging.api.MessageAccess;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.ReportRepository;
import com.nexora.moderation.infrastructure.SafetyLabelRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Report intake and triage.
 *
 * <h2>Reports join cases; they do not each create one</h2>
 * Ten people reporting the same post produces one case with ten reports. Anything else means ten reviewers
 * could each look at the same content — nine wasting their time and the tenth possibly disagreeing with the
 * others, which is how identical content ends up with different outcomes.
 *
 * <h2>Everything about intake is designed around one asymmetry</h2>
 * A rejected report is invisible to us and permanent for the reporter: somebody watching harassment happen
 * tried to tell us and we said no. A wrongly-accepted report costs a reviewer a minute. So intake is
 * deliberately permissive and triage is where judgement happens:
 *
 * <ul>
 *   <li>A poor reporting history <b>lowers priority</b>; it never refuses a report.</li>
 *   <li>A withdrawn report does <b>not</b> close the case. People are pressured into withdrawing.</li>
 *   <li>A duplicate returns {@code ALREADY_REPORTED} rather than a validation error, because "we already have
 *       it" is the true and useful answer.</li>
 * </ul>
 *
 * <p>The one thing intake does refuse is a report on content the reporter cannot see. That is not caution
 * about volume — it is that such a report is either a mistake or an attempt to confirm a private post exists.
 */
@Service
public class ReportService {

    private static final Logger log = LoggerFactory.getLogger(ReportService.class);

    /** Window for reporter-credibility and abuse signals. Long enough to see a pattern, short enough to forgive one. */
    private static final Duration REPUTATION_WINDOW = Duration.ofDays(90);

    /**
     * Reports in the window before a reporter's credibility starts being computed rather than assumed.
     *
     * <p>Below this, everybody gets the neutral 0.5. Computing a rate from two reports would give somebody who
     * filed one bad report a credibility of 0.5 and somebody who filed one good one a credibility of 1.0, and
     * neither number means anything.
     */
    private static final int MIN_REPORTS_FOR_CREDIBILITY = 5;

    private final ReportRepository reports;
    private final CaseRepository cases;
    private final SafetyLabelRepository labels;
    private final PolicyCatalogue policies;
    private final TriageScorer scorer;
    private final ReportableTargetResolver targets;
    private final MessageAccess messages;
    private final RateLimiter rateLimiter;
    private final Clock clock;

    private final AccountStandingService standing;
    private final org.springframework.beans.factory.ObjectProvider<com.nexora.platform.security.RiskScores>
            riskScores;
    /** The subject's declared country and language, copied onto a new case for the queue filters (V1067). */
    private final AccountDirectory accounts;
    /** {@code moderation.ReportCreated}, appended in the filing transaction. */
    private final com.nexora.platform.event.DomainEventPublisher events;

    public ReportService(ReportRepository reports,
                         CaseRepository cases,
                         SafetyLabelRepository labels,
                         PolicyCatalogue policies,
                         TriageScorer scorer,
                         ReportableTargetResolver targets,
                         MessageAccess messages,
                         RateLimiter rateLimiter,
                         Clock clock,
                         AccountStandingService standing,
                         org.springframework.beans.factory.ObjectProvider<com.nexora.platform.security.RiskScores>
                                 riskScores,
                         AccountDirectory accounts,
                         com.nexora.platform.event.DomainEventPublisher events) {
        this.events = events;
        this.standing = standing;
        this.riskScores = riskScores;
        this.accounts = accounts;
        this.reports = reports;
        this.cases = cases;
        this.labels = labels;
        this.policies = policies;
        this.scorer = scorer;
        this.targets = targets;
        this.messages = messages;
        this.rateLimiter = rateLimiter;
        this.clock = clock;
    }

    /**
     * Files a report.
     *
     * @throws NexoraException {@code ALREADY_REPORTED} when this reporter already reported this target,
     *         {@code VALIDATION_FAILED} for an unknown reason, {@code NOT_FOUND} when the target does not
     *         exist or is not visible to the reporter, {@code RATE_LIMITED}, {@code ACCOUNT_RESTRICTED} when
     *         the reporter's ability to report has been withdrawn for abuse
     */
    @Transactional
    public Receipt file(NexoraPrincipal reporter, Command command) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.REPORT_CREATE,
                RateLimiter.userKey(reporter.userId()));

        ReportReason reason = ReportReason.parse(command.reason())
                .orElseThrow(() -> NexoraException.validation("reason", "UNKNOWN",
                        "Choose a reason from the list."));

        ReportableTargetResolver.Target target = targets
                .resolveForReporter(reporter, command.targetType(), command.targetId())
                // 404 rather than 403, and the same code a missing target would give. A report attempt must
                // not be usable to discover that a friends-only post exists.
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        if (target.ownerId() != null && target.ownerId().equals(reporter.userId())) {
            // Reporting your own content is almost always a misunderstanding of what the button does. The
            // schema forbids it too; catching it here gives a comprehensible message instead of a 500.
            throw NexoraException.validation("targetId", "SELF_REPORT",
                    "You can delete your own content instead of reporting it.");
        }

        // First serialize the canonical target, including the case where no row has been created yet.
        // The duplicate check must also happen after this lock so a simultaneous same-reporter retry
        // sees the first committed report instead of becoming a uniqueness violation/500.
        cases.lockTargetCase(target.type(), target.id());
        boolean community = "COMMUNITY".equals(target.type());
        Optional<CaseEntity> communityCase = community
                ? cases.findOpenForTarget(target.type(), target.id()) : Optional.empty();
        if (community) {
            // Current case row precedes any community locks, matching the enforcement decision path.
            // Never retarget an existing immutable case subject after ownership changes.
            targets.requireCurrentCommunityTarget(reporter, target);
            if (communityCase.isPresent()
                    && !java.util.Objects.equals(communityCase.get().getSubjectUserId(), target.ownerId())) {
                throw NexoraException.conflict(ErrorCode.CONFLICT);
            }
        }
        Optional<ReportEntity> existing = reports.findByReporterAndTarget(
                reporter.userId(), target.type(), target.id());
        if (existing.isPresent()) {
            // Not an error state to be apologised for. We have their report; telling them so is the useful
            // response, and it is also what stops a frustrated reporter filing five more.
            throw NexoraException.conflict(ErrorCode.ALREADY_REPORTED);
        }

        Instant now = clock.instant();
        PolicyCatalogue.Policy policy = policies.inForce();
        PolicyCatalogue.ReasonPolicy reasonPolicy = policy.of(reason);

        Optional<CaseEntity> openCase = community ? communityCase : cases.findOpenForTarget(target.type(), target.id());
        boolean newCase = openCase.isEmpty();
        CaseEntity moderationCase = openCase
                .map(existingCase -> joinExistingCase(existingCase, reasonPolicy, now))
                .orElseGet(() -> openNewCase(reason, reasonPolicy, target, policy, now));

        ReportEntity report = new ReportEntity(
                Uuid7.generate(),
                moderationCase.getId(),
                reporter.userId(),
                reason,
                target.type(),
                target.id(),
                target.ownerId(),
                normaliseDetail(command.detail()),
                Boolean.TRUE.equals(command.alsoBlock()),
                command.sourceSurface(),
                now);
        reports.save(report);

        // A reported message needs an evidence window, or the reviewer opens the case and sees a message id and
        // nothing else. Opened here rather than in the resolver because it is a write and resolution must stay
        // side-effect free, and after the report exists so a rollback cannot leave a window with no report.
        //
        // This is the ONLY path by which message content becomes visible to staff. The window's bounds are fixed
        // by messaging at this moment and cannot be widened afterwards — see MessageAccess.evidenceFor.
        if ("MESSAGE".equals(target.type())) {
            messages.openEvidenceWindow(reporter, target.id(), reason.name(),
                            normaliseDetail(command.detail()))
                    .ifPresentOrElse(
                            windowId -> log.info("Report {} on message {} carries evidence window {}",
                                    report.getId(), target.id(), windowId),
                            () -> log.warn("Report {} on message {} has no evidence window; the reviewer "
                                    + "will see metadata only", report.getId(), target.id()));
        }

        // Rescore with the real reporter count now that the report exists. The initial score used a count of
        // one, and the eighth reporter on a case should move it up rather than being invisible until somebody
        // happens to re-run triage.
        rescore(moderationCase, reason, policy, reporter, target, now);

        // After the rescore, so the severity is the case's as triaged. Carries no reporter id and no detail — see
        // ModerationEvents.ReportCreated for why the outbox must never hold who reported whom.
        events.publish(new com.nexora.moderation.api.ModerationEvents.ReportCreated(
                null, report.getId(), moderationCase.getId(), reason.name(), target.type(), target.id(),
                newCase, moderationCase.getSeverity(), now));

        log.info("Report {} filed by {} on {}/{} -> case {} (reason={}, sev={}, queue={}, score={})",
                report.getId(), reporter.userId(), target.type(), target.id(),
                moderationCase.getId(), reason, moderationCase.getSeverity(),
                moderationCase.getQueueName(), moderationCase.getPriorityScore());

        return new Receipt(
                report.getId(),
                moderationCase.getId(),
                reasonPolicy.severity(),
                moderationCase.getEscalation() == CaseEntity.Escalation.IMMEDIATE,
                containmentApplied(moderationCase, target, reason, now));
    }

    /**
     * Withdraws a report the caller filed.
     *
     * <p>Marks the report and leaves the case open. Somebody can be pressured into withdrawing, or can change
     * their mind about wanting to be involved while the content still breaks the rules — neither is a reason
     * for us to stop looking. The withdrawal is recorded because it is real context for the reviewer, and
     * because a pattern of report-then-withdraw is itself a signal.
     */
    @Transactional
    public void withdraw(NexoraPrincipal reporter, UUID reportId) {
        ReportEntity report = reports.findById(reportId)
                .filter(candidate -> candidate.getReporterId().equals(reporter.userId()))
                // 404 for somebody else's report: confirming it exists would tell a prober that a particular
                // account reported a particular thing.
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.REPORT_NOT_FOUND));

        report.withdraw(clock.instant());
        reports.save(report);

        cases.findById(report.getCaseId()).ifPresent(moderationCase -> {
            // The reporter count drops, so priority drops. The case does not close.
            long remaining = reports.countDistinctReporters(moderationCase.getId());
            log.info("Report {} withdrawn; case {} now has {} distinct reporter(s) and stays open",
                    reportId, moderationCase.getId(), remaining);
        });
    }

    /** The caller's own reports, newest first. */
    @Transactional(readOnly = true)
    public List<Submitted> mine(NexoraPrincipal reporter, Instant before, int limit) {
        return reports.findByReporter(reporter.userId(), before, Limit.of(Math.max(1, Math.min(limit, 50))))
                .stream()
                .map(report -> new Submitted(
                        report.getId(),
                        report.getReason().name(),
                        report.getTargetType(),
                        report.getCreatedAt(),
                        report.isWithdrawn(),
                        // Deliberately not the case's status or outcome. A reporter learns that we acted, not
                        // what we did to somebody else's account — that is the other person's enforcement
                        // history, and disclosing it would make reporting a way to inspect it.
                        caseStatusForReporter(report.getCaseId())))
                .toList();
    }

    // ------------------------------------------------------------------ internals

    /**
     * Joins a report to an existing open case, escalating it if this report is more serious.
     *
     * <p>Passes the queue as well as the severity, so a case that becomes severity 4 moves to the queue that
     * works severity 4. Tightening only the deadline would leave a two-hour case in a two-day queue.
     */
    private CaseEntity joinExistingCase(CaseEntity existingCase,
                                        PolicyCatalogue.ReasonPolicy reasonPolicy,
                                        Instant now) {
        existingCase.addReporter(
                reasonPolicy.severity(),
                reasonPolicy.sla(),
                reasonPolicy.queueName(),
                minimumRoleFor(reasonPolicy.severity()),
                now);
        cases.save(existingCase);
        return existingCase;
    }

    private CaseEntity openNewCase(ReportReason reason,
                                   PolicyCatalogue.ReasonPolicy reasonPolicy,
                                   ReportableTargetResolver.Target target,
                                   PolicyCatalogue.Policy policy,
                                   Instant now) {
        CaseEntity moderationCase = CaseEntity.open(
                Uuid7.generate(),
                reason,
                reasonPolicy,
                CaseEntity.SourceType.USER_REPORT,
                target.ownerId(),
                target.type(),
                target.id(),
                minimumRoleFor(reasonPolicy.severity()),
                policy.version(),
                now);
        if (target.ownerId() != null) {
            moderationCase.recordSubjectLocale(SubjectLocale.of(accounts.findById(target.ownerId()).orElse(null)));
        }
        cases.save(moderationCase);
        return moderationCase;
    }

    /**
     * Recomputes and stores the case's priority.
     *
     * <p>Reads the reporter's credibility and the real reporter count. Every unknown signal is left at zero
     * rather than estimated — see {@code TriageScorer.Signals}, where the reasoning is that a plausible
     * invented value looks like information and is not.
     */
    private void rescore(CaseEntity moderationCase, ReportReason reason,
                         PolicyCatalogue.Policy policy, NexoraPrincipal reporter,
                         ReportableTargetResolver.Target target, Instant now) {
        int distinctReporters = (int) reports.countDistinctReporters(moderationCase.getId());
        Instant since = now.minus(REPUTATION_WINDOW);

        long filed = reports.countRecentByReporter(reporter.userId(), since);
        long withdrawn = reports.countRecentWithdrawnByReporter(reporter.userId(), since);

        TriageScorer.Signals signals = new TriageScorer.Signals(
                Math.max(1, distinctReporters),
                target.ownerIsMinor(),
                // The subject's decayed active strike weight, from this module's own strikes.
                subjectStrikeWeight(target.ownerId()),
                credibility(filed, withdrawn),
                target.impressions(),
                target.ownerId() != null && target.reporterIsSubject(),
                // The subject's computed account risk (security_account_risk, 0..1) through the platform port.
                // Absent — no assessment, no module, or a failed read — is 0, which is what "no evidence" means.
                subjectRisk(target.ownerId()),
                false,
                abuseScore(filed, withdrawn));

        moderationCase.setPriorityScore(scorer.score(reason, policy, signals));
        cases.save(moderationCase);
    }

    private double subjectStrikeWeight(UUID subjectId) {
        if (subjectId == null) {
            return 0.0;
        }
        try {
            return standing.standingOf(subjectId).activeStrikeWeight();
        } catch (RuntimeException e) {
            return 0.0;
        }
    }

    private double subjectRisk(UUID subjectId) {
        com.nexora.platform.security.RiskScores source = riskScores.getIfAvailable();
        if (subjectId == null || source == null) {
            return 0.0;
        }
        return source.riskOf(java.util.Set.of(subjectId)).getOrDefault(subjectId, 0.0);
    }

    /**
     * A reporter's credibility, 0..1.
     *
     * <p>Neutral until there is enough history to say anything. Computing a rate from two reports produces a
     * number that looks like a measurement and is noise.
     *
     * <p>Withdrawal rate is used as the proxy because it is the signal we actually have: whether a report was
     * ultimately actioned needs the case outcome, and joining that here would make intake depend on the
     * decision path. Recorded as a limitation rather than dressed up — a high withdrawal rate is weak evidence
     * of low-quality reporting, and it is weighted at 8% accordingly.
     */
    private static double credibility(long filed, long withdrawn) {
        if (filed < MIN_REPORTS_FOR_CREDIBILITY) {
            return 0.5;
        }
        double withdrawalRate = (double) withdrawn / filed;
        return Math.max(0.0, Math.min(1.0, 1.0 - withdrawalRate));
    }

    /**
     * Evidence of report abuse, 0..1. Subtracts from priority.
     *
     * <p>Volume alone is not abuse — a moderator of a large community legitimately files a lot. What this
     * measures is volume <em>combined with</em> a high withdrawal rate, which is the shape of somebody firing
     * reports at a target and then thinking better of it.
     */
    private static double abuseScore(long filed, long withdrawn) {
        if (filed < 20) {
            return 0.0;
        }
        double withdrawalRate = (double) withdrawn / filed;
        return withdrawalRate > 0.5 ? Math.min(1.0, withdrawalRate) : 0.0;
    }

    /**
     * Applies containment for an immediate-escalation report, if the policy asks for it.
     *
     * <p>{@code PENDING_REVIEW} hides the content while a human looks. It is not a decision: the author gets
     * no strike, nothing appears in their enforcement history, and lifting it leaves no record against them.
     * That distinction is what makes it defensible to apply before review — and the reason
     * {@code SafetyLabelRepository.findStaleContainment} exists is that it stops being defensible if it lasts.
     *
     * @return true when containment was applied, so the reporter's receipt can say the content is already
     *         hidden. Telling somebody who just reported a violent threat that we have hidden it while we look
     *         is materially different from telling them we have received their report
     */
    private boolean containmentApplied(CaseEntity moderationCase,
                                       ReportableTargetResolver.Target target,
                                       ReportReason reason,
                                       Instant now) {
        if (!reason.isImmediateEscalation()) {
            return false;
        }
        // Container readers do not consume this label. Future report intake for these types must
        // not advertise containment until a real current visibility policy exists.
        if ("COMMUNITY".equals(target.type()) || "PAGE".equals(target.type())) {
            return false;
        }
        SafetyLabelEntity.ContentType contentType;
        try {
            contentType = SafetyLabelEntity.ContentType.valueOf(target.type());
        } catch (IllegalArgumentException e) {
            // A target type that cannot carry a label — an account rather than content. The case still exists
            // and is still escalated; there is simply nothing to hide.
            return false;
        }

        if (labels.findActive(contentType.name(), target.id()).isPresent()) {
            // Already contained or already removed. Not an error, and not something to overwrite: a REMOVED
            // label is a decision and must not be downgraded to containment by a later report.
            return true;
        }

        labels.save(new SafetyLabelEntity(
                Uuid7.generate(),
                contentType,
                target.id(),
                SafetyLabelEntity.LabelType.PENDING_REVIEW,
                "Automatically limited while we review a report",
                moderationCase.getId(),
                null,
                now));

        log.warn("Containment applied to {}/{} pending review of case {} (reason={})",
                target.type(), target.id(), moderationCase.getId(), reason);
        return true;
    }

    /**
     * What a reporter is told about the case their report joined.
     *
     * <p>Three states, and deliberately not the outcome. A reporter learns that we looked and finished; they do
     * not learn what happened to the other account, because that is the other person's enforcement history and
     * telling one user about another's penalties would make the report button an inspection tool.
     */
    private String caseStatusForReporter(UUID caseId) {
        return cases.findById(caseId)
                .map(moderationCase -> switch (moderationCase.getStatus()) {
                    case OPEN, REOPENED -> "RECEIVED";
                    case IN_REVIEW -> "UNDER_REVIEW";
                    case DECIDED, CLOSED -> "REVIEWED";
                })
                .orElse("RECEIVED");
    }

    /**
     * The minimum reviewer role for a severity.
     *
     * <p>Severity 5 requires a senior moderator. Not because junior reviewers are less careful, but because
     * those categories carry confirmation requirements and legal exposure, and the ladder should not put
     * somebody in a position where the correct action is outside their permissions.
     */
    private static String minimumRoleFor(int severity) {
        return severity >= 5 ? "SENIOR_MODERATOR" : "MODERATOR";
    }

    private static String normaliseDetail(String detail) {
        if (detail == null) {
            return null;
        }
        String trimmed = detail.strip();
        if (trimmed.isEmpty()) {
            return null;
        }
        return trimmed.length() > 2000 ? trimmed.substring(0, 2000) : trimmed;
    }

    // ------------------------------------------------------------------ types

    /**
     * @param targetType {@code POST} | {@code COMMENT} | {@code MESSAGE} | {@code STORY} | {@code PROFILE}
     * @param detail     the reporter's own words, optional. Free text because a taxonomy is always incomplete
     * @param alsoBlock  whether the reporter also blocked. Recorded because it changes the useful follow-up:
     *                   somebody who has already blocked does not need to be told they will not see the author
     */
    public record Command(
            String reason,
            String targetType,
            UUID targetId,
            String detail,
            Boolean alsoBlock,
            String sourceSurface
    ) {
        /** Never prints the detail: it is what a user typed and this can reach a log line. */
        @Override
        public String toString() {
            return "Command[reason=%s, target=%s/%s]".formatted(reason, targetType, targetId);
        }
    }

    /**
     * What the reporter gets back.
     *
     * @param escalated   true when the report went to the immediate-escalation path. Surfaced because a person
     *                    reporting a violent threat deserves to know it is being treated as urgent
     * @param contentLimited true when the content is already hidden pending review
     */
    public record Receipt(
            UUID reportId,
            UUID caseId,
            int severity,
            boolean escalated,
            boolean contentLimited
    ) {
    }

    /** One of the caller's own reports. */
    public record Submitted(
            UUID reportId,
            String reason,
            String targetType,
            Instant createdAt,
            boolean withdrawn,
            String status
    ) {
    }
}
