package com.nexora.moderation.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * What moderation tells the rest of the platform after a decision takes effect.
 *
 * <h2>Why this file exists</h2>
 * {@code NotificationCategory.ENFORCEMENT_NOTICE} was catalogued, exempted from every preference and budget so
 * it could not be muted, and produced by nothing. So enforcement was silent: a post was removed, a strike
 * landed, a feature was restricted, and the account it happened to was told nothing at all. They discovered it
 * by finding their own post missing.
 *
 * <p>That is not only a product failure. {@code docs/moderation/MODERATION_SYSTEM.md} makes the appeal the
 * counterweight to every enforcement decision, and an appeal window that opens without anybody being told it has
 * opened is not a counterweight. {@code moderation_enforcement.appealable} has always been written; nothing
 * carried that fact to the person entitled to use it.
 *
 * <h2>The payload carries ids and an action, and no rationale</h2>
 * Never the reviewer's private notes, never the reporter, never the report count, never free text. Those live on
 * {@code moderation_decision} and are readable only through a staff surface. What the subject is entitled to is
 * what was done, under which published rule, whether it expires, and whether they can appeal — which is exactly
 * this record.
 *
 * <p>{@code policyRule} is a published rule <em>identifier</em> from {@code moderation_policy}, not prose, for
 * the same reason {@link SecurityAlertShape the security alerts} carry a kind: the client renders localised copy
 * from the catalogue, and a rule id in a payload cannot accidentally become an unreviewed sentence written by a
 * moderator in a hurry.
 *
 * <h2>The reporter is never told anything by this</h2>
 * Deliberately. Telling a reporter that their report succeeded tells them their target was punished, which on a
 * harassment report is information that can be used against the target. Report outcomes are visible only on the
 * reporter's own report row, without the action.
 *
 * @see SecurityAlertShape
 */
public final class ModerationEvents {

    private ModerationEvents() {
    }

    /**
     * Marker for the doc reference above. Not a type anybody implements.
     *
     * <p>Exists so the javadoc can point at the parallel decision in {@code auth.api.SecurityEvents} without
     * creating a bytecode dependency from {@code moderation} to {@code auth} — a {@code @see} on a real class
     * would, and ArchUnit would rightly fail it.
     */
    interface SecurityAlertShape {
    }

    /**
     * A decision's consequences were applied to an account.
     *
     * <p>Published from inside the same transaction as the labels, restrictions and strike, so the notice is
     * durable exactly when the enforcement is. Published only when there is a subject and the action was not
     * {@code NO_ACTION} — the same condition under which {@code moderation_enforcement} gets a row, because that
     * row and this event are two halves of one fact and a discrepancy between them would be a notice with no
     * record or a record nobody was told about.
     *
     * @param subjectUserId  the account the action was taken against, and the recipient of the notice
     * @param enforcementId  the {@code moderation_enforcement} row. The client fetches the readable notice with
     *                       this rather than trusting anything in the payload
     * @param action         the {@code DecisionEntity.Action} name. A string rather than the enum, because the
     *                       enum lives in {@code moderation.domain} and a payload type must not drag a domain
     *                       class across a module boundary
     * @param policyRule     the published rule identifier the decision cited
     * @param expiresAt      when a time-limited action lapses; null when it does not expire
     * @param appealable     whether an appeal may be filed. Carried so the notice can offer the route rather
     *                       than making the recipient discover it
     * @param strikeApplied  whether this cost a strike. Distinguishes "your post was removed" from "your post
     *                       was removed and your account now has a mark on it", which are different messages
     * @param targetType     the case's target type ({@code POST}, {@code COMMENT}, …), or null for a case with no
     *                       content target. Additive (schema version unchanged): lets {@code search} drop a removed
     *                       post's document instead of leaving it to occupy a candidate slot until the read-time
     *                       label filter discards it
     * @param targetId       the case's target id, paired with {@code targetType}
     */
    public record EnforcementApplied(
            UUID eventId,
            UUID subjectUserId,
            UUID enforcementId,
            UUID decisionId,
            String action,
            String policyRule,
            Instant expiresAt,
            boolean appealable,
            boolean strikeApplied,
            String targetType,
            UUID targetId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "moderation.EnforcementApplied";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return subjectUserId;
        }

        @Override
        public String aggregateType() {
            return "enforcement";
        }

        /**
         * The subject, not the reviewer.
         *
         * <p>The deciding staff account is deliberately absent from this event entirely. A notice that named the
         * reviewer would put an individual staff member's identity in front of somebody who has just been
         * penalised, which {@code MODERATION_SYSTEM.md} rules out and which the page-verification notification
         * already avoids for the same reason. Enforcement is the platform's action.
         */
        @Override
        public UUID actorId() {
            return subjectUserId;
        }
    }

    /**
     * A decision was reversed, on a successful appeal.
     *
     * <p>A separate type rather than a flag on {@link EnforcementApplied}, because a consumer must not be able to
     * treat the two the same by forgetting to read a boolean. The notice a reversal produces is the one people
     * most want to receive, and getting it wrong in the silent direction — a restored account nobody told — wastes
     * the entire appeal mechanism.
     *
     * @param strikeExpunged whether a strike was struck from the record rather than merely expired. The
     *                       distinction is the whole point of a successful appeal: expired says we were right and
     *                       it aged out, expunged says we were wrong
     * @param targetType     the content type of a safety label this reversal lifted ({@code POST}, …), or null
     *                       when none was lifted. Additive: lets {@code search} re-index a post whose removal was
     *                       overturned, which it had dropped on {@link EnforcementApplied}
     * @param targetId       the lifted label's content id, paired with {@code targetType}
     */
    public record EnforcementReversed(
            UUID eventId,
            UUID subjectUserId,
            UUID decisionId,
            String action,
            boolean strikeExpunged,
            String targetType,
            UUID targetId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "moderation.EnforcementReversed";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return subjectUserId;
        }

        @Override
        public String aggregateType() {
            return "enforcement";
        }

        @Override
        public UUID actorId() {
            return subjectUserId;
        }
    }

    /**
     * A report was filed and attached to a case (new or existing).
     *
     * <h2>No reporter, anywhere in the envelope</h2>
     * Not in the payload, and {@link #actorId()} is null rather than the reporter. Who reported whom is the most
     * sensitive fact moderation holds — the subject of a harassment report must never be able to learn it — and it
     * already lives in exactly one place, {@code moderation_report.reporter_id}, behind staff permissions. An outbox
     * row is replayed, dead-lettered and logged, and is not reached by the deletion saga, so a reporter id on it
     * would be a second, unerased, less-guarded copy. A consumer that genuinely needs the reporter (there is none
     * today) reads it from {@code moderation} through a staff-gated port.
     *
     * <p>No reason detail either: the free text a reporter typed is user content. {@code reason} is the
     * {@link ReportReason} name, an enum.
     *
     * <p>Triage is synchronous in {@code ReportService.file} (the case is scored and queued in the same
     * transaction), so there is no polling loop for this to replace. It exists for the analytics and security
     * consumers the catalogue designs, and so report volume is observable without reading the reports table.
     *
     * @param caseId     the case the report joined or opened
     * @param targetType {@code POST}, {@code COMMENT}, {@code USER}, {@code MESSAGE}, …
     * @param newCase    true when this report opened the case rather than joining an open one
     * @param severity   the case severity after this report (1–5)
     */
    public record ReportCreated(
            UUID eventId,
            UUID reportId,
            UUID caseId,
            String reason,
            String targetType,
            UUID targetId,
            boolean newCase,
            int severity,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "moderation.ReportCreated";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return reportId;
        }

        @Override
        public String aggregateType() {
            return "report";
        }

        /** Null by design: see the record comment. The report is not attributed in the outbox. */
        @Override
        public UUID actorId() {
            return null;
        }
    }
}
