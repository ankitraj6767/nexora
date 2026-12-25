package com.nexora.moderation.web;

import com.nexora.moderation.domain.AppealService;
import com.nexora.moderation.domain.EnforcementService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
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
 * Appeals, and the account-status surface an appeal is filed from.
 *
 * <h2>Account status comes first</h2>
 * {@code GET /account-status} is the endpoint that makes appeals possible at all. Somebody cannot appeal a
 * decision they were never told about, and "my account stopped working and I don't know why" is the most common
 * unappealable grievance a platform creates. So the status surface lists every active restriction with its end
 * time, every notice with the rule it cites, and the decision id to appeal against.
 *
 * <p>It is built from {@code moderation_enforcement} and {@code moderation_strike} only, never from
 * {@code moderation_decision} — the reviewer's private rationale and identity are on the decision, and there is
 * no path from this endpoint to them. That is structural rather than a discipline somebody has to remember.
 *
 * <h2>An appeal cannot make things worse</h2>
 * There is no outcome above the original. If appealing could raise a penalty, the people most likely to have been
 * wrongly penalised would not risk it — and a risky appeal is not a right.
 */
@RestController
@RequestMapping("/api/v1")
public class AppealController {

    private final AppealService appeals;
    private final EnforcementService enforcement;

    public AppealController(AppealService appeals, EnforcementService enforcement) {
        this.appeals = appeals;
        this.enforcement = enforcement;
    }

    /**
     * The caller's own standing: strikes, restrictions and notices.
     *
     * <p>Readable by every account at any time, including one in good standing — which returns
     * {@code inGoodStanding: true} and empty lists. A surface that only exists when something is wrong is one
     * people find for the first time in the worst moment.
     */
    @GetMapping("/account-status")
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public EnforcementService.AccountStatus accountStatus() {
        return enforcement.statusFor(CurrentPrincipal.require().userId());
    }

    /** Files an appeal against a decision about the caller's own account. */
    @PostMapping("/appeals")
    @RequiresPermission(Permission.APPEALS_APPEAL_CREATE_OWN)
    @ResponseStatus(HttpStatus.CREATED)
    public AppealService.Filed file(@Valid @RequestBody FileAppealRequest request) {
        return appeals.file(CurrentPrincipal.require(), request.decisionId(),
                request.statement(), request.structuredReason());
    }

    /**
     * The caller's own appeals, with outcomes.
     *
     * <p>Includes the outcome note, unlike a case rationale. The note is written <em>for</em> the appellant — an
     * appeal decision they cannot read is not an answer, and the reviewer is told as much when they write it.
     */
    @GetMapping("/appeals")
    @RequiresPermission(Permission.APPEALS_APPEAL_READ_OWN)
    public List<AppealService.Mine> mine(
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return appeals.mine(CurrentPrincipal.require(), limit);
    }

    /**
     * The appeals queue, longest-waiting first.
     *
     * <p>Ordered by deadline rather than by the severity of the original decision, unlike every case queue: an
     * appeal is somebody living with a penalty they say is wrong, and the cost of waiting is the same whatever
     * the original was about.
     */
    @GetMapping("/moderation/appeals")
    @RequiresPermission(value = Permission.APPEALS_APPEAL_READ_ANY, audited = true)
    public List<AppealService.Queued> queue(
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return appeals.queue(CurrentPrincipal.require(), limit);
    }

    @PostMapping("/moderation/appeals/{appealId}/assign")
    @RequiresPermission(value = Permission.APPEALS_APPEAL_ASSIGN, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void assign(@PathVariable UUID appealId) {
        appeals.assign(CurrentPrincipal.require(), appealId);
    }

    /**
     * Decides an appeal.
     *
     * <p>Refuses the original decider, again — {@link AppealService#assign} already did, and assignment and
     * decision are separate calls with the second being the one that matters. The database carries the same
     * constraint, for the case no service check can reach: a data fix or an admin tool.
     */
    @PostMapping("/moderation/appeals/{appealId}/decision")
    @RequiresPermission(value = Permission.APPEALS_APPEAL_DECIDE, audited = true)
    public AppealService.Decided decide(@PathVariable UUID appealId,
                                        @Valid @RequestBody DecideAppealRequest request) {
        return appeals.decide(CurrentPrincipal.require(), appealId,
                request.outcome(), request.note());
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param decisionId      from the account-status notice. The only piece of a decision a user is given
     * @param statement       the appellant's own words. Optional: somebody who simply disagrees should not have
     *                        to compose an argument to be heard
     * @param structuredReason an optional category, so an appeal can be routed without parsing prose
     */
    public record FileAppealRequest(
            @NotNull UUID decisionId,
            @Size(max = 2000) String statement,
            @Size(max = 48) String structuredReason
    ) {
        /** Never prints the statement: it is what a user wrote about their own case. */
        @Override
        public String toString() {
            return "FileAppealRequest[decisionId=%s, reason=%s]".formatted(decisionId, structuredReason);
        }
    }

    /**
     * @param outcome {@code UPHELD} | {@code OVERTURNED} | {@code MODIFIED} | {@code INVALID}. There is nothing
     *                above the original, by construction
     * @param note    required when the outcome changes the original. The appellant reads this
     */
    public record DecideAppealRequest(
            @NotBlank @Size(max = 16) String outcome,
            @Size(max = 2000) String note
    ) {
        @Override
        public String toString() {
            return "DecideAppealRequest[outcome=%s]".formatted(outcome);
        }
    }
}
