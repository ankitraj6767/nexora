package com.nexora.moderation.web;

import com.nexora.moderation.domain.CaseService;
import com.nexora.moderation.domain.DecisionService;
import com.nexora.moderation.domain.QueueBrowseService;
import com.nexora.moderation.domain.QueueFilter;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * The moderator's console API.
 *
 * <h2>Claiming is the interesting endpoint</h2>
 * {@code POST /cases/claim} takes a case with {@code FOR UPDATE SKIP LOCKED} and returns a lock token that must
 * come back with the decision. Two moderators cannot hold the same case, and a moderator whose twenty minutes
 * lapsed cannot decide from a stale page — they get a {@code 409} telling them to reload rather than silently
 * overwriting a colleague's work.
 *
 * <h2>Why the decision endpoint's permission is coarser than its behaviour</h2>
 * {@code @RequiresPermission} is declared once per handler and cannot depend on the request body. A permanent ban
 * and a content label arrive at the same endpoint, so the annotation carries the weaker requirement and
 * {@link DecisionService} checks the stronger one against the chosen action. Declaring the stronger permission
 * here would stop a moderator labelling anything; declaring only the weaker one and not re-checking would let a
 * moderator issue a permanent ban.
 *
 * <h2>No endpoint here returns content</h2>
 * A case carries a target type and id. Fetching the content is a separate, separately-audited read, so
 * "moderator opened the queue" and "moderator looked at this person's post" are distinguishable in the audit log
 * rather than collapsed into one event.
 */
@RestController
@RequestMapping("/api/v1/moderation")
public class ModerationController {

    private final CaseService cases;
    private final DecisionService decisions;
    private final QueueBrowseService queueBrowse;

    public ModerationController(CaseService cases, DecisionService decisions, QueueBrowseService queueBrowse) {
        this.cases = cases;
        this.decisions = decisions;
        this.queueBrowse = queueBrowse;
    }

    /** Queue depths and overdue counts. */
    @GetMapping("/queues")
    @RequiresPermission(Permission.MODERATION_QUEUE_READ)
    public List<CaseService.QueueSummary> queues() {
        return cases.queueSummaries(CurrentPrincipal.require());
    }

    /**
     * Reads a queue without claiming, in claim order, filtered on the server and cursor-paged.
     *
     * <p>{@code country} additionally needs {@code users:pii:read:case} and is audited — see {@link QueueFilter}.
     * Cases opened before V1067 carry no country or language and match neither filter.
     *
     * @param severity minimum severity, 1–5
     * @param only     {@code OVERDUE} or {@code ESCALATED}
     */
    @GetMapping("/queues/{queueName}/cases")
    @RequiresPermission(Permission.MODERATION_QUEUE_READ)
    public Page<CaseService.CaseSummary> peek(@PathVariable String queueName,
                                              @RequestParam(name = "severity", required = false) Integer severity,
                                              @RequestParam(name = "reason", required = false) String reason,
                                              @RequestParam(name = "targetType", required = false)
                                              String targetType,
                                              @RequestParam(name = "country", required = false) String country,
                                              @RequestParam(name = "language", required = false) String language,
                                              @RequestParam(name = "only", required = false) String only,
                                              @RequestParam(name = "cursor", required = false) String cursor,
                                              @RequestParam(name = "limit", required = false) Integer limit) {
        NexoraPrincipal viewer = CurrentPrincipal.require();
        return queueBrowse.peek(viewer, queueName,
                QueueFilter.parse(viewer, severity, reason, targetType, country, language, only), cursor, limit);
    }

    /**
     * Claims the next case in a queue.
     *
     * <p>{@code 204} when the queue holds nothing this reviewer may take, rather than an empty object. "Nothing
     * for you" and "here is a case" are different outcomes and a client should not have to inspect a body to
     * tell them apart.
     */
    @PostMapping("/queues/{queueName}/claim")
    @RequiresPermission(value = Permission.MODERATION_CASE_ASSIGN_SELF, audited = true)
    public ResponseEntity<CaseService.ClaimedCase> claim(@PathVariable String queueName) {
        return cases.claimNext(CurrentPrincipal.require(), queueName)
                .map(ResponseEntity::ok)
                .orElseGet(() -> ResponseEntity.noContent().build());
    }

    /** The cases this reviewer currently holds. */
    @GetMapping("/cases/mine")
    @RequiresPermission(Permission.MODERATION_CASE_READ)
    public List<CaseService.CaseSummary> mine() {
        return cases.claimedBy(CurrentPrincipal.require());
    }

    @GetMapping("/cases/{caseId}")
    @RequiresPermission(value = Permission.MODERATION_CASE_READ, audited = true)
    public CaseService.CaseDetail read(@PathVariable UUID caseId) {
        return cases.read(CurrentPrincipal.require(), caseId);
    }

    /**
     * Releases a claim.
     *
     * <p>Does not require the lock token, unlike deciding. Releasing is the safe direction — the worst outcome is
     * that somebody else picks the case up — whereas requiring a token would leave a reviewer with a stale page
     * unable to put a case back, so it would sit locked until the reaper ran.
     */
    @PostMapping("/cases/{caseId}/release")
    @RequiresPermission(Permission.MODERATION_CASE_RELEASE)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void release(@PathVariable UUID caseId) {
        cases.release(CurrentPrincipal.require(), caseId);
    }

    /**
     * Escalates a case to a more senior queue.
     *
     * <p>Returns it to the queue rather than keeping it assigned: the point of escalating is different eyes, and
     * staying assigned to the escalator would mean it never reaches them.
     */
    @PostMapping("/cases/{caseId}/escalate")
    @RequiresPermission(value = Permission.MODERATION_CASE_ESCALATE, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void escalate(@PathVariable UUID caseId,
                         @Valid @RequestBody(required = false) EscalateRequest request) {
        cases.escalate(CurrentPrincipal.require(), caseId, request == null ? null : request.note());
    }

    /**
     * Records a decision and applies it.
     *
     * <p>The lock token is required. See the class comment for why the permission here is the weaker of the two
     * and where the stronger one is checked.
     */
    @PostMapping("/cases/{caseId}/decision")
    @RequiresPermission(value = Permission.MODERATION_DECISION_CREATE, audited = true)
    @ResponseStatus(HttpStatus.CREATED)
    public DecisionService.Outcome decide(@PathVariable UUID caseId,
                                          @Valid @RequestBody DecideRequest request) {
        return decisions.decide(CurrentPrincipal.require(), caseId, new DecisionService.Command(
                request.action(),
                request.lockToken(),
                request.policyRule(),
                request.rationale(),
                request.durationSeconds(),
                request.strikeDelta(),
                request.supersedesDecisionId(), request.ownerExplanation(), request.ownerRemediation()));
    }

    /**
     * Severe decisions still waiting for a second approver.
     *
     * <p>A work queue rather than an audit view. Every entry is a permanent ban or a law-enforcement referral
     * that has been decided and is <b>not yet in effect</b> — enforcement is deferred until
     * {@link #confirm} — so an entry sitting here is somebody waiting on a decision the platform has made and
     * not carried out. There is deliberately no auto-approval timeout, because a two-person control with a
     * timeout is a one-person control with a delay.
     */
    @GetMapping("/decisions/awaiting-confirmation")
    @RequiresPermission(Permission.MODERATION_CASE_READ)
    public List<DecisionService.Pending> awaitingConfirmation(
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return decisions.awaitingConfirmation(CurrentPrincipal.require(), limit);
    }

    /**
     * Confirms a severe decision as the second approver, <b>and this is what applies it</b>.
     *
     * <p>Not a signature on something already done. A {@code PERMANENT_BAN} recorded by {@code POST /decisions}
     * has no effect until this call: the strike, the account state change and the labels all happen here. Until
     * it was moved, enforcement ran at decide time and this endpoint only wrote an approval row, which made the
     * two-person control a record of agreement rather than a condition of action.
     *
     * <p>The confirmer must not be the decider, and must not be the subject — a two-person control satisfied by
     * one person is not a control, from either direction.
     *
     * <p>{@code 204} on a repeat call. Confirming twice is a double-click, and the idempotency is load-bearing
     * now that enforcement hangs off it: a second application would mean two strikes for one decision.
     */
    @PostMapping("/decisions/{decisionId}/confirm")
    @RequiresPermission(value = Permission.MODERATION_DECISION_CREATE_SEVERE, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void confirm(@PathVariable UUID decisionId) {
        decisions.confirm(CurrentPrincipal.require(), decisionId);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param lockToken      from the claim response. A stale one is a {@code 409 CASE_LOCKED}
     * @param policyRule     the specific rule broken. Required, minimum length enforced — "violates our
     *                       guidelines" is not something anybody can appeal against
     * @param rationale      internal notes. Never shown to the subject; the appeal's outcome note is what they
     *                       read
     * @param durationSeconds required for a temporary suspension or feature restriction. A "temporary" action
     *                       with no end is a permanent one nobody chose
     * @param strikeDelta    null uses the action's default for the case severity
     */
    public record DecideRequest(
            @NotBlank @Size(max = 48) String action,
            @NotNull UUID lockToken,
            @NotBlank @Size(max = 120) String policyRule,
            @Size(max = 2000) String rationale,
            Integer durationSeconds,
            Integer strikeDelta,
            UUID supersedesDecisionId,
            @Size(max = com.nexora.moderation.domain.DecisionEntity.OWNER_EXPLANATION_MAX) String ownerExplanation,
            @Size(max = com.nexora.moderation.domain.DecisionEntity.OWNER_REMEDIATION_MAX) String ownerRemediation
    ) {
        /** Never prints the rationale: it is staff prose about a user. */
        @Override
        public String toString() {
            return "DecideRequest[action=%s, rule=%s, duration=%s]"
                    .formatted(action, policyRule, durationSeconds);
        }
    }

    public record EscalateRequest(@Size(max = 500) String note) {
        @Override
        public String toString() {
            return "EscalateRequest[hasNote=%s]".formatted(note != null && !note.isBlank());
        }
    }
}
