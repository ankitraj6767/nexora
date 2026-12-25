package com.nexora.moderation.domain;

import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.RestrictionRepository;
import com.nexora.moderation.infrastructure.SafetyLabelRepository;
import com.nexora.moderation.infrastructure.StrikeRepository;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;

/**
 * The three pieces of upkeep moderation needs to run unattended.
 *
 * <h2>None of these is what makes the rule true</h2>
 * That is the point worth stating up front, because a maintenance worker is easy to mistake for the enforcement
 * mechanism:
 *
 * <ul>
 *   <li>A <b>lock</b> expires because {@code CaseEntity.holdsLock} checks the timestamp. The reaper clears the
 *       columns so the case is claimable again; it is not what stops a stale decision.</li>
 *   <li>A <b>restriction</b> ends because {@code RestrictionRepository.isRestricted} checks the expiry. The
 *       worker tidies the row and lets us send the "you can post again" notice.</li>
 *   <li>A <b>strike</b> decays because {@code StrikeEntity.effectiveWeightAt} computes it from timestamps. The
 *       worker materialises {@code state} so the partial index stays a useful filter.</li>
 * </ul>
 *
 * <p>So a worker that has been down for a week leaves untidy rows and unsent notices, not wrong answers. That
 * separation is deliberate: every one of these is a rule somebody is living with, and none of them should depend
 * on a scheduled job having run.
 *
 * <h2>Stale containment is reported, not fixed</h2>
 * {@link #reportStaleContainment} logs and counts; it does not lift. Content contained by an unreviewed
 * severity-5 report is an author who has been silently taken down, and the right response is a person looking at
 * the case — auto-lifting would restore possible child-safety material because a queue was slow.
 */
@Component
@ConditionalOnProperty(name = "nexora.moderation.maintenance.enabled", matchIfMissing = true)
public class ModerationMaintenanceWorker {

    private static final Logger log = LoggerFactory.getLogger(ModerationMaintenanceWorker.class);

    private static final int BATCH = 200;

    /**
     * How long containment may sit before it is reported as stale.
     *
     * <p>Two hours, against a fifteen-minute SLA on the categories that produce containment. Deliberately far
     * looser than the SLA: this is not the SLA alarm, it is the "somebody has been silenced and nobody has
     * looked" alarm, and it should fire rarely enough to be believed.
     */
    private static final Duration CONTAINMENT_ALARM_AFTER = Duration.ofHours(2);

    private final CaseRepository cases;
    private final RestrictionRepository restrictions;
    private final StrikeRepository strikes;
    private final SafetyLabelRepository labels;
    private final com.nexora.moderation.infrastructure.ReachLimitRepository reachLimits;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public ModerationMaintenanceWorker(CaseRepository cases,
                                       RestrictionRepository restrictions,
                                       StrikeRepository strikes,
                                       SafetyLabelRepository labels,
                                       PlatformTransactionManager transactions,
                                       Clock clock,
                                       ObjectProvider<MeterRegistry> meters,
                                       com.nexora.moderation.infrastructure.ReachLimitRepository reachLimits) {
        this.reachLimits = reachLimits;
        this.cases = cases;
        this.restrictions = restrictions;
        this.strikes = strikes;
        this.labels = labels;
        this.clock = clock;
        this.meters = meters;

        this.transaction = new TransactionTemplate(transactions);
        this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * Returns cases whose reviewer walked away.
     *
     * <p>Every minute, because a case held by a closed laptop sits at the top of its queue invisible to
     * everybody — the worst kind of backlog, since queue depth still looks fine and the SLA clock is running.
     */
    @Scheduled(fixedDelayString = "${nexora.moderation.maintenance.lock-interval-ms:60000}",
            initialDelayString = "${nexora.moderation.maintenance.initial-delay-ms:30000}")
    public void releaseStaleLocks() {
        try {
            Instant now = clock.instant();
            Integer released = transaction.execute(status -> {
                int count = 0;
                for (CaseEntity moderationCase : cases.findStaleLocks(now, Limit.of(BATCH))) {
                    // The repository holds the same row lock as claim/decision. Recheck the state at
                    // the cutoff as a defensive invariant before changing owner and status.
                    if (moderationCase.getStatus() != CaseEntity.Status.IN_REVIEW
                            || !moderationCase.isLockExpired(now)) {
                        continue;
                    }
                    moderationCase.release();
                    cases.save(moderationCase);
                    count++;
                }
                return count;
            });
            if (released != null && released > 0) {
                log.info("Released {} stale case lock(s)", released);
                count("nexora.moderation.locks.released", released);
            }
        } catch (RuntimeException e) {
            // Never let the scheduler thread die: a dead reaper is silent, and the symptom is a queue that
            // slowly stops handing out its oldest cases.
            log.error("Stale lock release pass failed", e);
        }
    }

    /**
     * Tidies expired restrictions and materialises expired strikes.
     *
     * <p>Every five minutes. Neither is urgent, because neither is what ends the restriction or the strike — see
     * the class comment.
     */
    @Scheduled(fixedDelayString = "${nexora.moderation.maintenance.expiry-interval-ms:300000}",
            initialDelayString = "${nexora.moderation.maintenance.initial-delay-ms:30000}")
    public void expireTimeBoxedEnforcement() {
        try {
            Instant now = clock.instant();

            Integer lifted = transaction.execute(status -> {
                int count = 0;
                for (var restriction : restrictions.findExpired(now, Limit.of(BATCH))) {
                    // Lifted by no actor: this is time passing, not a person's decision. A null lifter is how
                    // "it expired" is told apart from "a reviewer ended it early" in the record.
                    restriction.lift(null, now);
                    restrictions.save(restriction);
                    count++;
                }
                return count;
            });

            Integer expired = transaction.execute(status -> {
                int count = 0;
                for (var strike : strikes.findExpired(now, Limit.of(BATCH))) {
                    strike.markExpired();
                    strikes.save(strike);
                    count++;
                }
                return count;
            });

            // Reach limits past their end. As with restrictions, the read path already ignores an expired limit
            // (ReachLimitRepository checks expires_at) — this makes the record say so, with no actor.
            Integer reachLifted = transaction.execute(status -> {
                int count = 0;
                for (ReachLimitEntity limit : reachLimits.findExpired(now, Limit.of(BATCH))) {
                    limit.lift(null, limit.getExpiresAt());
                    reachLimits.save(limit);
                    count++;
                }
                return count;
            });
            if ((lifted != null && lifted > 0) || (expired != null && expired > 0)
                    || (reachLifted != null && reachLifted > 0)) {
                log.info("Enforcement expiry pass: {} restriction(s) lifted, {} strike(s) expired, "
                                + "{} reach limit(s) ended", lifted, expired, reachLifted);
            }
        } catch (RuntimeException e) {
            log.error("Enforcement expiry pass failed", e);
        }
    }

    /**
     * Reports containment that nobody has reviewed.
     *
     * <p>Reports, and does not lift. Auto-lifting would restore possible child-safety material because a queue
     * was slow, which is the wrong failure to choose. The right response is a person, so this makes the situation
     * visible and stops there.
     */
    @Scheduled(fixedDelayString = "${nexora.moderation.maintenance.containment-interval-ms:600000}",
            initialDelayString = "${nexora.moderation.maintenance.initial-delay-ms:30000}")
    public void reportStaleContainment() {
        try {
            Instant cutoff = clock.instant().minus(CONTAINMENT_ALARM_AFTER);
            var stale = labels.findStaleContainment(cutoff, Limit.of(BATCH));
            long active = labels.countActiveContainment();

            gauge("nexora.moderation.containment.active", active);
            gauge("nexora.moderation.containment.stale", stale.size());

            if (!stale.isEmpty()) {
                // WARN, not INFO. Each of these is somebody whose content is hidden and whose case nobody has
                // opened, and it should page rather than scroll past.
                log.warn("{} piece(s) of content have been contained pending review for over {}h. "
                                + "Each is an author silenced by an unreviewed report.",
                        stale.size(), CONTAINMENT_ALARM_AFTER.toHours());
            }
        } catch (RuntimeException e) {
            log.error("Stale containment report pass failed", e);
        }
    }

    private void count(String metric, int amount) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter(metric).increment(amount);
        }
    }

    private void gauge(String metric, long value) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.gauge(metric, value);
        }
    }
}
