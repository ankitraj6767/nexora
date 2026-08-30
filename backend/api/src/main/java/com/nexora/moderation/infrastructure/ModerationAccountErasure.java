package com.nexora.moderation.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * The participant that mostly does not delete.
 *
 * <h2>Enforcement history survives an erasure, and it has to</h2>
 * The reason is not administrative convenience. If deleting an account erased its moderation record, then deleting
 * and re-registering would be a complete reset — and it would be the cheapest possible one. Every strike, every
 * suspension, every ban would be one signup away from never having happened. A platform that offers that has no
 * enforcement system; it has a delay before re-offending.
 *
 * <p>So {@code moderation_case}, {@code moderation_report}, {@code moderation_decision},
 * {@code moderation_strike}, {@code moderation_restriction} and {@code moderation_enforcement} are kept. The
 * account they name no longer exists, and after {@code identity} runs the only thing linking these rows to a person
 * is the user id — which, once {@code identity_user} is gone, resolves to nothing but the tombstone's pseudonym.
 * That is the design: the enforcement record persists, and the ability to turn it back into a named human does not.
 *
 * <h2>What is deleted</h2>
 * The rows that are about a person's <em>experience</em> rather than their conduct:
 * <ul>
 *   <li>{@code moderation_wellbeing_optout} — what they chose to see or not see. A preference, not a record.</li>
 *   <li>{@code moderation_exposure_ledger} — how much distressing content they were shown. Kept to protect them,
 *       meaningless once there is nobody to protect, and a fairly intimate record of what somebody looked at.</li>
 * </ul>
 *
 * <h2>Reports they filed are kept, and that is a genuinely hard call</h2>
 * A report is partly a record of the reporter. Deleting reports on erasure would mean that anyone who reported
 * abuse and later left took the evidence with them — including the evidence in cases still open against the person
 * they reported. The reporter's identity is already handled: reports are not shown to the subject, and the
 * moderation surface never returns a reporter id to anyone outside the review path.
 *
 * <p>Both retentions are named and returned, with dates. See {@code AccountErasure.Retention} for why the naming
 * matters more than the retention.
 */
@Component
public class ModerationAccountErasure implements AccountErasure {

    /**
     * How long enforcement history is kept after erasure.
     *
     * <p>Five years. Long enough that the ban-evasion signal is still useful — the whole point is that it outlasts
     * the patience of somebody trying to reset their record — and long enough to defend a decision if it is
     * challenged. Not indefinite, because "forever" is not a retention period, it is the absence of one.
     *
     * <p>Nothing enforces this today: no sweep deletes moderation rows five years after a deletion. The date
     * returned to the person is therefore a stated commitment rather than a scheduled job, and saying so is the
     * point of this comment. Recorded in {@code TODO.md}.
     */
    private static final int ENFORCEMENT_RETENTION_YEARS = 5;

    /** Retained rows, in the order a person would think of them. */
    private static final List<String> RETAINED_TABLES = List.of(
            "moderation_case",
            "moderation_report",
            "moderation_decision",
            "moderation_strike",
            "moderation_restriction",
            "moderation_enforcement",
            "moderation_conflict");

    private final TableEraser eraser;
    private final Clock clock;

    public ModerationAccountErasure(TableEraser eraser, Clock clock) {
        this.eraser = eraser;
        this.clock = clock;
    }

    @Override
    public String participantName() {
        return "moderation";
    }

    @Override
    public int order() {
        return ORDER_SETTINGS;
    }

    @Override
    public Set<String> tablesCovered() {
        Set<String> covered = new java.util.HashSet<>(RETAINED_TABLES);
        covered.add("moderation_wellbeing_optout");
        covered.add("moderation_exposure_ledger");
        return Set.copyOf(covered);
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;
        removed += eraser.eraseBy("moderation_wellbeing_optout", "user_id", userId);
        removed += eraser.eraseBy("moderation_exposure_ledger", "user_id", userId);

        List<Retention> retained = new ArrayList<>();

        long enforcementRows =
                eraser.countBy("moderation_decision", "subject_user_id", userId)
                        + eraser.countBy("moderation_strike", "user_id", userId)
                        + eraser.countBy("moderation_enforcement", "user_id", userId)
                        + eraser.countBy("moderation_restriction", "user_id", userId);

        if (enforcementRows > 0) {
            retained.add(new Retention(
                    "Your enforcement history (%d record%s)".formatted(
                            enforcementRows, enforcementRows == 1 ? "" : "s"),
                    "We keep a record of moderation decisions so that deleting an account is not a way to "
                            + "clear it. It is no longer linked to your name, email or any other detail "
                            + "about you.",
                    clock.instant().plus(ENFORCEMENT_RETENTION_YEARS * 365L, ChronoUnit.DAYS)));
        }

        long reportsFiled = eraser.countBy("moderation_report", "reporter_id", userId);
        if (reportsFiled > 0) {
            retained.add(new Retention(
                    "Reports you filed (%d)".formatted(reportsFiled),
                    "Some may still be open, or may be evidence in a decision somebody has appealed. "
                            + "Removing them would remove the evidence somebody else's case rests on.",
                    clock.instant().plus(ENFORCEMENT_RETENTION_YEARS * 365L, ChronoUnit.DAYS)));
        }

        return Result.of(removed, retained);
    }
}
