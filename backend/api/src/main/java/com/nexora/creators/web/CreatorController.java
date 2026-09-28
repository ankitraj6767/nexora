package com.nexora.creators.web;

import com.nexora.creators.api.CreatorDashboard;
import com.nexora.creators.api.CreatorFollowerSeries;
import com.nexora.creators.domain.CreatorDashboardService;
import com.nexora.creators.domain.CreatorFollowerService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * A creator's own view of how their pages are doing.
 *
 * <h2>{@code /me} and nothing else</h2>
 * There is no {@code /creators/&#123;userId&#125;}. The permission is {@code :own}-scoped and every route here reads
 * the caller from the session, so there is no id in a path for somebody to substitute. That is a deliberate absence
 * rather than a missing feature: "another person's creator dashboard" has no legitimate caller — staff who need to
 * look at a page use the admin surfaces, which are separately permissioned and audited.
 *
 * <p>Both routes require {@code analytics:creator-insights:read:own}, which is granted to {@code CREATOR} and
 * {@code BUSINESS} accounts. Until now that permission was granted and checked by no endpoint, which meant a role
 * that claimed to unlock creator insights unlocked nothing.
 */
@RestController
@RequestMapping("/api/v1/creators")
public class CreatorController {

    private final CreatorDashboardService dashboard;
    private final CreatorFollowerService followers;

    public CreatorController(CreatorDashboardService dashboard, CreatorFollowerService followers) {
        this.dashboard = dashboard;
        this.followers = followers;
    }

    /**
     * The caller's follower movement per UTC day: {@code {from, to, followers, days: [{date, gained, lost, net,
     * total}]}}. {@code days} defaults to 30 and is clamped to 1..90.
     *
     * <p>Owner-only: the account is the caller's, there is no id in the path. Counts only — the series never says who
     * followed or unfollowed.
     */
    @GetMapping("/me/followers/series")
    @RequiresPermission(Permission.ANALYTICS_CREATOR_INSIGHTS_READ_OWN)
    public CreatorFollowerSeries followerSeries(@RequestParam(name = "days", required = false) Integer days) {
        return followers.forCaller(CurrentPrincipal.require(), days);
    }

    /**
     * Every page the caller holds a role on, with engagement over a window.
     *
     * @param days window length. Clamped to 1..90 rather than refused above the ceiling
     */
    @GetMapping("/me/dashboard")
    @RequiresPermission(Permission.ANALYTICS_CREATOR_INSIGHTS_READ_OWN)
    public CreatorDashboard dashboard(
            @RequestParam(name = "days", required = false) Integer days) {
        return dashboard.forCaller(CurrentPrincipal.require(), days);
    }

    /**
     * One page's line from the dashboard, for a page the caller holds a role on.
     *
     * <p>Answers {@code 404} for a page the caller holds no role on, whether or not it exists. This surface is
     * about the caller's own pages, so one that is not theirs is one it does not have — and a page in
     * {@code DRAFT} stays secret, which is the rule {@code pages} applies everywhere.
     */
    @GetMapping("/me/pages/{pageId}")
    @RequiresPermission(Permission.ANALYTICS_CREATOR_INSIGHTS_READ_OWN)
    public CreatorDashboard.PageLine page(
            @PathVariable UUID pageId,
            @RequestParam(name = "days", required = false) Integer days) {
        return dashboard.forPage(CurrentPrincipal.require(), pageId, days);
    }
}
