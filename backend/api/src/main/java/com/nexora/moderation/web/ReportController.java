package com.nexora.moderation.web;

import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.moderation.domain.ReportService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;

/**
 * Reporting, for the people who use the product.
 *
 * <h2>Deliberately permissive</h2>
 * A rejected report is invisible to us and permanent for the reporter: somebody watching harassment happen tried
 * to tell us and we said no. A wrongly-accepted report costs a reviewer a minute. Every choice on this surface
 * follows from that asymmetry — a poor reporting history lowers priority rather than refusing, a duplicate gets
 * "we already have it" rather than an error, and a withdrawal does not close the case.
 *
 * <p>The one refusal is a report on content the reporter cannot see, and that is not about volume: such a report
 * is either a mistake or an attempt to confirm a private post exists.
 *
 * <h2>What a reporter is not told</h2>
 * {@code GET /reports} returns whether we have reviewed a report, never what we decided. The outcome is another
 * account's enforcement history, and disclosing it would turn the report button into a way to inspect it.
 */
@RestController
@RequestMapping("/api/v1/reports")
public class ReportController {

    private final ReportService reports;
    private final RestrictionCheck restrictions;

    public ReportController(ReportService reports, RestrictionCheck restrictions) {
        this.reports = reports;
        this.restrictions = restrictions;
    }

    /**
     * The reasons a client may offer.
     *
     * <p>Anonymous, because a report form has to be renderable before somebody signs in — and because the list
     * is the platform's own policy vocabulary, which is public by nature. The severities are deliberately absent
     * from the response: telling a reporter which reason gets the fastest review is an invitation to pick the
     * most severe one regardless of what happened.
     */
    @GetMapping("/reasons")
    @PermitAnonymous(reason = "A report form must be renderable before sign-in. The list is the platform's own "
            + "policy vocabulary and is public by nature; severities and SLAs are omitted so nobody learns "
            + "which reason gets the fastest review.")
    public List<ReasonOption> reasons() {
        return Arrays.stream(ReportReason.values())
                .map(reason -> new ReasonOption(reason.name(), reason == ReportReason.SOMETHING_ELSE))
                .toList();
    }

    /**
     * Files a report.
     *
     * <p>{@code REPORT} is itself a restrictable capability, checked here. It is used rarely and only for a
     * sustained pattern of abusive reporting, because taking away somebody's ability to report is taking away
     * their ability to ask for help.
     */
    @PostMapping
    @RequiresPermission(Permission.REPORTS_REPORT_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public ReportService.Receipt file(@Valid @RequestBody FileReportRequest request) {
        var actor = CurrentPrincipal.require();
        restrictions.requireNotRestricted(actor.userId(), RestrictionCheck.Capability.REPORT);

        return reports.file(actor, new ReportService.Command(
                request.reason(),
                request.targetType(),
                request.targetId(),
                request.detail(),
                request.alsoBlock(),
                request.sourceSurface()));
    }

    /** The caller's own reports. */
    @GetMapping
    @RequiresPermission(Permission.REPORTS_REPORT_READ_OWN)
    public List<ReportService.Submitted> mine(
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return reports.mine(CurrentPrincipal.require(), before, limit);
    }

    /**
     * Withdraws a report.
     *
     * <p>Does not close the case, and the response says nothing about the case at all. Somebody can be pressured
     * into withdrawing, or can want out of the process while the content still breaks the rules — neither is a
     * reason for us to stop looking.
     */
    @DeleteMapping("/{reportId}")
    @RequiresPermission(Permission.REPORTS_REPORT_WITHDRAW_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void withdraw(@PathVariable UUID reportId) {
        reports.withdraw(CurrentPrincipal.require(), reportId);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param targetType {@code POST}, {@code PROFILE} (or {@code USER}), {@code COMMENT}, {@code MESSAGE},
     *                   {@code STORY}, or {@code SHORT_VIDEO}. A short-video item id resolves through its
     *                   readable companion post and is recorded as that canonical POST in case/report history.
     *                   Unsupported or invisible targets return the same 404 as an unknown id.
     * @param detail     the reporter's own words. Optional, and free text, because a taxonomy is always
     *                   incomplete and the thing that happened may not fit one
     * @param alsoBlock  whether the reporter also blocked. Recorded because it changes the useful follow-up
     */
    public record FileReportRequest(
            @NotBlank @Size(max = 48) String reason,
            @NotBlank @Size(max = 24) String targetType,
            @NotNull UUID targetId,
            @Size(max = 2000) String detail,
            Boolean alsoBlock,
            @Size(max = 48) String sourceSurface
    ) {
        /** Never prints the detail: it is what a user typed and this can reach a log line. */
        @Override
        public String toString() {
            return "FileReportRequest[reason=%s, target=%s/%s]".formatted(reason, targetType, targetId);
        }
    }

    /**
     * @param isCatchAll true for the one reason that exists because a taxonomy is always incomplete. Flagged so
     *                   a client can render it last and separately rather than alphabetically among the others
     */
    public record ReasonOption(String reason, boolean isCatchAll) {
    }
}
