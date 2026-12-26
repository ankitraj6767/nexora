package com.nexora.moderation.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the account's enforcement history, its own appeals, and the reports it filed.
 *
 * <h2>Reports the account filed, never reports filed about it</h2>
 * The single most important boundary in this participant. {@code moderation_report} names a
 * {@code reporter_id} and a {@code target_user_id}, so reading it on {@code target_user_id} would tell somebody
 * exactly who reported them, when, and in what words. There is no version of that disclosure that is safe: reporting
 * is only usable if it is not a way of picking a fight, and a data export that reveals reporters is the same failure
 * as a block that tells the blocked person.
 *
 * <p>So the query is on {@code reporter_id} and nothing else, and what is withheld is stated as an omission. The
 * account's own enforcement history — what was done to it, under which policy rule, and when it expires — is
 * exported in full from {@code moderation_enforcement} and {@code moderation_strike}, because that is the record of
 * decisions taken about the person, and it is precisely what an appeal is argued from.
 *
 * <h2>Staff identities and private rationale are withheld</h2>
 * {@code decision_id} is not exported on any dataset. It is the key to {@code moderation_decision}, which holds the
 * reviewer's internal notes — the same reason the account-status surface is built from {@code moderation_enforcement}
 * and {@code moderation_strike} only. {@code adjusted_by}, {@code adjust_note}, {@code assignee_id} and
 * {@code decided_by} are withheld for the narrower reason that they name individual staff members, and an enforcement
 * decision must not become a person to go after.
 *
 * <p>{@code outcome_note} on an appeal <em>is</em> exported: it is written to be read by the appellant, and it is the
 * reason a decision was upheld or overturned.
 */
@Component
public class ModerationAccountExport implements AccountExport {

    private static final List<String> REPORT_COLUMNS = List.of(
            "id", "reason", "target_type", "target_id", "target_user_id", "detail", "also_blocked",
            "source_surface", "withdrawn_at", "created_at");

    private static final List<String> ENFORCEMENT_COLUMNS = List.of(
            "id", "action", "reason", "policy_rule", "expires_at", "notice_sent_at", "appealable",
            "reversed_at", "created_at", "quarantine_community_id",
            "quarantine_owner_explanation", "quarantine_owner_remediation");

    private static final List<String> STRIKE_COLUMNS = List.of(
            "id", "severity", "weight", "issued_at", "expires_at", "state", "expunged_at");

    private static final List<String> APPEAL_COLUMNS = List.of(
            "id", "statement", "structured_reason", "status", "outcome", "outcome_note",
            "sla_deadline", "created_at", "decided_at");

    private final TableExporter exporter;

    public ModerationAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "moderation";
    }

    @Override
    public int order() {
        return ORDER_HISTORY;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "moderation_report", REPORT_COLUMNS,
                "moderation_enforcement", ENFORCEMENT_COLUMNS,
                "moderation_strike", STRIKE_COLUMNS,
                "moderation_appeal", APPEAL_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset reports = sink.dataset("moderation_reports_you_filed",
                "Reports you made",
                "Every report you filed: what you reported, the reason you chose, anything you wrote, "
                        + "and whether you withdrew it.");
        exporter.exportBy("moderation_report", REPORT_COLUMNS, "reporter_id", userId, "created_at",
                reports::row);

        Dataset enforcement = sink.dataset("moderation_actions_against_you",
                "Actions taken on your account",
                "Every enforcement action on your account: what was done, the policy rule it was taken "
                        + "under, when it expires, and whether it has since been reversed.");
        exporter.exportBy("moderation_enforcement", ENFORCEMENT_COLUMNS, "user_id", userId, "created_at",
                enforcement::row);

        Dataset strikes = sink.dataset("moderation_strikes",
                "Strikes",
                "Strikes on the account, their weight and severity, when each expires, and any that "
                        + "were expunged after a successful appeal.");
        exporter.exportBy("moderation_strike", STRIKE_COLUMNS, "user_id", userId, "issued_at",
                strikes::row);

        Dataset appeals = sink.dataset("moderation_appeals_you_made",
                "Appeals you made",
                "Each appeal you filed, what you wrote, the outcome, and the explanation you were "
                        + "given.");
        exporter.exportBy("moderation_appeal", APPEAL_COLUMNS, "appellant_id", userId, "created_at",
                appeals::row);

        sink.omit("Reports other people made about you",
                "Reporting has to be safe to do. If an export named the person who reported you, "
                        + "reporting would become a way of starting an argument, and the people who most "
                        + "need it would stop using it. What was decided about your account, and under "
                        + "which rule, is in the actions file.");
        sink.omit("Reviewers' internal notes, and which staff member handled a case",
                "A reviewer's working notes are not a decision, and a decision must not become a person "
                        + "to pursue. The reasoning you are entitled to is the policy rule on each action "
                        + "and the explanation on each appeal, both of which are here.");
    }
}
