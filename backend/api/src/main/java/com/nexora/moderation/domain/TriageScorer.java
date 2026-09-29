package com.nexora.moderation.domain;

import com.nexora.moderation.api.ReportReason;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Turns a report's context into a queue priority.
 *
 * <h2>Deterministic, and that is a requirement rather than a preference</h2>
 * The same inputs always produce the same score. No randomness, no clock beyond the values passed in, no
 * model. Two consequences follow, and both matter more than any accuracy this could buy by being cleverer:
 *
 * <ul>
 *   <li>A score can be <b>explained</b>. When somebody asks why their report sat for two days, the answer is a
 *       list of numbers rather than a shrug. A queue nobody can explain is a queue nobody can be held to.</li>
 *   <li>A weight change can be <b>evaluated</b>. Re-scoring yesterday's cases under new weights produces a
 *       before/after distribution, which is what makes "raise victim vulnerability to 20" a decision with
 *       evidence instead of a guess.</li>
 * </ul>
 *
 * <h2>Immediate escalation is not scored at all</h2>
 * {@link #score} returns {@link #IMMEDIATE_SCORE} for a reason carrying immediate escalation, before computing
 * anything. That asymmetry is the single most important line in the class: a triage score is a heuristic, and
 * a heuristic capable of <em>lowering</em> the priority of a child-safety report has no acceptable failure
 * mode. Skipping the computation is stronger than clamping it, because there is nothing to clamp wrongly.
 *
 * <h2>Reporter abuse is subtractive</h2>
 * {@code reporterAbuseSignal} carries a negative weight in the policy. Without it, coordinated false reporting
 * becomes a way to move a target up the queue — a weapon rather than a safety mechanism. It reduces priority;
 * it never rejects a report, because somebody with a poor reporting history can still be the person being
 * harassed.
 */
@Component
public class TriageScorer {

    private static final Logger log = LoggerFactory.getLogger(TriageScorer.class);

    /**
     * The score an immediate-escalation case carries.
     *
     * <p>100 rather than a sentinel, so it sorts correctly against computed scores without the claim query
     * needing to know about it. The queue ordering additionally puts {@code escalation_rank} (IMMEDIATE = 0) first, so
     * even a computed 100 cannot overtake a genuine escalation.
     */
    public static final int IMMEDIATE_SCORE = 100;

    /**
     * Computes a case's priority.
     *
     * @param signals the observable context. Every field is a fact we already have rather than something
     *                inferred, because a triage input that needs a model is a triage input that cannot be
     *                explained
     */
    public int score(ReportReason reason, PolicyCatalogue.Policy policy, Signals signals) {
        if (reason.isImmediateEscalation()) {
            // Not scored. See the class comment.
            return IMMEDIATE_SCORE;
        }

        PolicyCatalogue.ReasonPolicy reasonPolicy = policy.of(reason);

        // Each term is normalised to 0..1 and then multiplied by its configured weight, so the weights in
        // moderation_policy.triage_weights read as percentages and can be reasoned about as a budget.
        double total = 0;
        total += policy.weight("severityNorm") * normalise(reasonPolicy.severity(), 1, 5);
        total += policy.weight("velocityNorm") * velocity(signals.distinctReporters());
        total += policy.weight("victimVulnerability") * (signals.victimIsMinor() ? 1.0 : 0.0);
        total += policy.weight("subjectHistory") * subjectHistory(signals.subjectActiveStrikeWeight());
        total += policy.weight("reporterCredibility") * signals.reporterCredibility();
        total += policy.weight("contentReach") * reach(signals.contentImpressions());
        total += policy.weight("relationshipSignal") * (signals.reporterIsTargeted() ? 1.0 : 0.0);
        total += policy.weight("accountRiskSignal") * signals.subjectRiskScore();
        total += policy.weight("duplicateContentSignal") * (signals.nearDuplicateContent() ? 1.0 : 0.0);

        // Negative weight, so this subtracts. Kept in the same loop shape as the others rather than special-
        // cased, because a reader should be able to see that the sign comes from the policy and not from here.
        total += policy.weight("reporterAbuseSignal") * signals.reporterAbuseScore();

        int bounded = (int) Math.round(Math.max(0, Math.min(99, total)));

        // 99 rather than 100 for anything computed: 100 is reserved for genuine escalation, so a computed
        // score can never be mistaken for one in a log line or a dashboard.
        if (log.isDebugEnabled()) {
            log.debug("Triage score {} for {} (reporters={}, subjectStrikes={}, reach={})",
                    bounded, reason, signals.distinctReporters(),
                    signals.subjectActiveStrikeWeight(), signals.contentImpressions());
        }
        return bounded;
    }

    // ------------------------------------------------------------------ terms

    private static double normalise(int value, int min, int max) {
        if (max <= min) {
            return 0;
        }
        return Math.max(0.0, Math.min(1.0, (double) (value - min) / (max - min)));
    }

    /**
     * How many distinct people reported this, on a curve that saturates.
     *
     * <p>Logarithmic rather than linear. The difference between one reporter and five is a real signal; the
     * difference between fifty and five hundred is almost none, and treating it linearly would let a
     * coordinated campaign dominate the queue by volume alone. Saturating at ten is where the marginal
     * reporter stops telling us anything new.
     */
    private static double velocity(int distinctReporters) {
        if (distinctReporters <= 1) {
            return 0.0;
        }
        return Math.min(1.0, Math.log(distinctReporters) / Math.log(10));
    }

    /**
     * The subject's existing strike weight.
     *
     * <p>Saturates at 4, which is the ladder's top. A repeat subject is more likely to have done it again, and
     * that is legitimate prioritisation — but it must not become a presumption of guilt, which is why this is
     * 12% of the budget rather than dominant, and why crossing any threshold still requires a human decision.
     */
    private static double subjectHistory(double activeStrikeWeight) {
        return Math.max(0.0, Math.min(1.0, activeStrikeWeight / 4.0));
    }

    /**
     * How many people have seen the content.
     *
     * <p>Reach matters because harm scales with audience: the same post seen by ten people and by ten thousand
     * are not equally urgent. Logarithmic and saturating at about a hundred thousand impressions, for the same
     * reason as velocity — above that the number stops changing the answer.
     */
    private static double reach(long impressions) {
        if (impressions <= 0) {
            return 0.0;
        }
        return Math.min(1.0, Math.log10(impressions) / 5.0);
    }

    /**
     * The context a triage score is computed from.
     *
     * @param distinctReporters       reporters, not reports
     * @param victimIsMinor           whether the reported-about account is in a minor age band. Raises priority
     *                                sharply and is one of the few binary terms
     * @param subjectActiveStrikeWeight the subject's current decayed strike weight, 0..4
     * @param reporterCredibility     0..1, from the reporter's history of actioned reports. Raises priority;
     *                                never rejects
     * @param contentImpressions      how widely the content has been seen
     * @param reporterIsTargeted      whether the reporter is the person the content is about. A first-person
     *                                report of harassment is different from a bystander's, and the difference
     *                                is that the reporter is the one living with it
     * @param subjectRiskScore        0..1 anti-abuse risk on the subject account
     * @param nearDuplicateContent    whether the same content has been posted by several accounts. A spam
     *                                signal, weighted low because the most-duplicated content on any platform
     *                                is innocent
     * @param reporterAbuseScore      0..1 evidence that this reporter files reports abusively. Subtracts
     */
    public record Signals(
            int distinctReporters,
            boolean victimIsMinor,
            double subjectActiveStrikeWeight,
            double reporterCredibility,
            long contentImpressions,
            boolean reporterIsTargeted,
            double subjectRiskScore,
            boolean nearDuplicateContent,
            double reporterAbuseScore
    ) {

        /**
         * The signals available for a first report with no context loaded.
         *
         * <p>Deliberately not "all zeros plus a guess". Every unknown is zero, which produces a score driven
         * almost entirely by severity — the honest answer when we know nothing else, and a much better default
         * than inventing a plausible middle value that would look like information.
         */
        public static Signals forFirstReport(boolean reporterIsTargeted) {
            return new Signals(1, false, 0, 0.5, 0, reporterIsTargeted, 0, false, 0);
        }
    }
}
