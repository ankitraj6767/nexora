package com.nexora.admin.web;

import com.nexora.admin.domain.AdminDashboardSeriesService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Charts for the admin dashboard. The overview's live figures stay on {@code GET /admin/dashboard}
 * ({@code AdminAuditController}); this serves the daily rollups beside them.
 */
@RestController
@RequestMapping("/api/v1/admin")
public class AdminDashboardController {

    private final AdminDashboardSeriesService series;

    public AdminDashboardController(AdminDashboardSeriesService series) {
        this.series = series;
    }

    /**
     * {@code ?metric=<AdminDashboardSeriesService.SeriesMetric key>&days=30} — audience ({@code dau}, {@code wau},
     * {@code mau}, {@code dau_mau_ratio}), registrations and retention, the event-derived rates, and the daily volumes
     * ({@code posts_created}, {@code messages_sent}, … and the {@code *_per_dau} ratios)
     * → {@code {metric, source, from, to, points: [{date, value, sampleSize}], withheldDays, caveats}}.
     *
     * <p>Not audited, like {@code /admin/dashboard}: platform-wide aggregates under the analytics minimum-bucket rule,
     * no account-level data. Retention additionally needs {@code analytics:cohort:read:aggregate}, checked in the
     * service because it depends on the parameter.
     */
    @GetMapping("/dashboard/series")
    @RequiresPermission(Permission.ANALYTICS_DASHBOARD_READ)
    public AdminDashboardSeriesService.Series dashboardSeries(
            @RequestParam("metric") String metric,
            @RequestParam(name = "days", required = false) Integer days) {
        return series.series(CurrentPrincipal.require(), metric, days);
    }
}
