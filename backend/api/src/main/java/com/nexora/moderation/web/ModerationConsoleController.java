package com.nexora.moderation.web;

import com.nexora.moderation.domain.CaseService;
import com.nexora.moderation.domain.ModerationBrowseService;
import com.nexora.moderation.domain.StaffCaseService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.web.RequestContext;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.UUID;

/**
 * The staff console's browse, lookup and intake routes, alongside {@link ModerationController}'s queue work.
 *
 * <h2>Every route is audited by its handler</h2>
 * Each is {@code audited = true} and each service method writes its own row, with the filters or the target, in the
 * request's transaction — so none of them relies on the interceptor's fallback, and a failed audit write fails the
 * request rather than leaving an unrecorded read.
 *
 * <h2>The content read is the sensitive one</h2>
 * {@code GET /content/{type}/{id}} shows a reviewer content its audience rule may hide from everybody else, outside
 * any case they hold. It therefore carries the case-scoped content permission, requires a justification header like
 * the contact read does, records the fields shown, and refuses messages outright: message content reaches staff
 * only through the evidence window a participant's report opens.
 */
@RestController
@RequestMapping("/api/v1/moderation")
public class ModerationConsoleController {

    private final ModerationBrowseService browse;
    private final StaffCaseService staffCases;
    private final com.nexora.moderation.domain.ModerationInsightService insights;

    public ModerationConsoleController(ModerationBrowseService browse, StaffCaseService staffCases,
                                       com.nexora.moderation.domain.ModerationInsightService insights) {
        this.browse = browse;
        this.staffCases = staffCases;
        this.insights = insights;
    }

    /**
     * Near-duplicate clusters: recent posts from at least {@code minAuthors} different accounts sharing one SimHash,
     * largest first. Ids, counts and times only — no body text. Audited as a list read.
     */
    @GetMapping("/duplicates")
    @RequiresPermission(value = Permission.MODERATION_CASE_READ, audited = true)
    public com.nexora.moderation.domain.ModerationInsightService.ClusterPage duplicates(
            @RequestParam(name = "windowHours", required = false) Integer windowHours,
            @RequestParam(name = "minAuthors", required = false) Integer minAuthors,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return insights.clusters(CurrentPrincipal.require(), windowHours, minAuthors, limit);
    }

    /** The posts in one cluster, newest first. Open a case on any of them with {@code POST /moderation/cases}. */
    @GetMapping("/duplicates/{simhash}")
    @RequiresPermission(value = Permission.MODERATION_CASE_READ, audited = true)
    public com.nexora.moderation.domain.ModerationInsightService.MemberPage duplicateMembers(
            @PathVariable String simhash,
            @RequestParam(name = "windowHours", required = false) Integer windowHours,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return insights.members(CurrentPrincipal.require(), simhash, windowHours, limit);
    }

    /**
     * The moderation policy: per reason, severity, SLA, containment, escalation and the queue it routes to, plus the
     * triage weights. The version in force, or {@code ?version=} for the one a past decision cited.
     */
    @GetMapping("/policy")
    @RequiresPermission(Permission.MODERATION_CASE_READ)
    public com.nexora.moderation.domain.ModerationInsightService.PolicyView policy(
            @RequestParam(name = "version", required = false) Integer version) {
        return insights.policy(version);
    }

    /**
     * The report browser. Metadata only: no reporter identity, no reporter text.
     *
     * @param status {@code WITHDRAWN} or a case status
     */
    @GetMapping("/reports")
    @RequiresPermission(value = Permission.REPORTS_REPORT_READ_ANY, audited = true)
    public Page<ModerationBrowseService.ReportView> reports(
            @RequestParam(name = "status", required = false) String status,
            @RequestParam(name = "reason", required = false) String reason,
            @RequestParam(name = "targetType", required = false) String targetType,
            @RequestParam(name = "subjectUserId", required = false) UUID subjectUserId,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return browse.reports(CurrentPrincipal.require(), status, reason, targetType, subjectUserId, cursor,
                limit);
    }

    /**
     * Decisions, newest first. {@code actorId} other than the caller's own, and {@code decidedBy} on other people's
     * decisions, need {@code audit:log:search} — see {@link ModerationBrowseService#decisions}.
     */
    @GetMapping("/decisions")
    @RequiresPermission(value = Permission.MODERATION_CASE_READ, audited = true)
    public Page<ModerationBrowseService.DecisionView> decisions(
            @RequestParam(name = "action", required = false) String action,
            @RequestParam(name = "actorId", required = false) UUID actorId,
            @RequestParam(name = "subjectUserId", required = false) UUID subjectUserId,
            @RequestParam(name = "since", required = false) Instant since,
            @RequestParam(name = "until", required = false) Instant until,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return browse.decisions(CurrentPrincipal.require(), action, actorId, subjectUserId, since, until, cursor,
                limit);
    }

    /** Cases, newest first; with {@code targetType} and {@code targetId}, the cases about one piece of content. */
    @GetMapping("/cases")
    @RequiresPermission(value = Permission.MODERATION_CASE_READ, audited = true)
    public Page<CaseService.CaseSummary> cases(
            @RequestParam(name = "targetType", required = false) String targetType,
            @RequestParam(name = "targetId", required = false) UUID targetId,
            @RequestParam(name = "status", required = false) String status,
            @RequestParam(name = "reason", required = false) String reason,
            @RequestParam(name = "subjectUserId", required = false) UUID subjectUserId,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return browse.cases(CurrentPrincipal.require(), targetType, targetId, status, reason, subjectUserId, cursor,
                limit);
    }

    /**
     * A case-agnostic snapshot of a POST, COMMENT, STORY, PAGE, COMMUNITY or USER, with its active safety label and
     * open cases. {@code MESSAGE} is a {@code 403}.
     */
    @GetMapping("/content/{targetType}/{targetId}")
    @RequiresPermission(value = Permission.POSTS_POST_READ_CASE, requiresJustification = true, audited = true)
    public ModerationBrowseService.ContentSnapshot content(
            @PathVariable String targetType,
            @PathVariable UUID targetId,
            @RequestHeader(RequestContext.HEADER_JUSTIFICATION) String justification) {
        return browse.content(CurrentPrincipal.require(), targetType, targetId, justification);
    }

    /**
     * Opens a staff-raised case, or returns the open case already on that target.
     *
     * <p>{@code 201} when a case was created, {@code 200} with the existing case otherwise — the difference a client
     * needs to say "opened" versus "already in review", without inspecting the body.
     */
    @PostMapping("/cases")
    @RequiresPermission(value = Permission.MODERATION_CASE_CREATE, audited = true)
    public ResponseEntity<StaffCaseService.Opened> open(@Valid @RequestBody OpenCaseRequest request) {
        StaffCaseService.Opened opened = staffCases.open(CurrentPrincipal.require(), new StaffCaseService.Command(
                request.targetType(), request.targetId(), request.reason(), request.note(), request.severity()));
        return ResponseEntity.status(opened.created() ? HttpStatus.CREATED : HttpStatus.OK).body(opened);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param reason   a report reason from {@code GET /api/v1/reports/reasons}
     * @param note     why this needs review; stored on the case and as the audit row's reason
     * @param severity optional, 1–5; raises the reason's policy severity, never lowers it
     */
    public record OpenCaseRequest(
            @NotBlank @Size(max = 24) String targetType,
            @NotNull UUID targetId,
            @NotBlank @Size(max = 48) String reason,
            @NotBlank @Size(min = 10, max = 1000) String note,
            @Min(1) @Max(5) Integer severity
    ) {
        /** Never prints the note. */
        @Override
        public String toString() {
            return "OpenCaseRequest[target=%s/%s, reason=%s, severity=%s]"
                    .formatted(targetType, targetId, reason, severity);
        }
    }
}
