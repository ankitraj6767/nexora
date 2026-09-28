package com.nexora.feed.web;

import com.nexora.feed.domain.FeedExperimentService;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;

/**
 * The staff view of the personalised-ranking experiment.
 *
 * <p>{@code flags:read}, the same permission as {@code GET /admin/flags}: this is the evidence behind one flag's
 * state. Read-only — the only write the experiment has is the guardrail's automated disable, and turning the flag
 * back on is an ordinary {@code PUT /admin/flags/{key}/rollout}.
 *
 * <p>Response: {@code { flagKey, experimentEnabled, flagEnabled, rolloutPercent, guardrailConfig, guardrail,
 * days: [{day, variant, pagesServed, itemsServed, impressions, hidePost, hideAuthor, notInterested, negative,
 * negativePerImpression}], nextCursor }}. Paged by day with a keyset cursor ({@code before}, a UTC date,
 * exclusive); two rows per day, one per variant. Counts only — neither table has a user or post column.
 */
@RestController
@RequestMapping("/api/v1/admin/feed")
public class FeedExperimentController {

    private final FeedExperimentService experiments;

    public FeedExperimentController(FeedExperimentService experiments) {
        this.experiments = experiments;
    }

    @GetMapping("/experiments")
    @RequiresPermission(Permission.FLAGS_READ)
    public FeedExperimentService.Overview experiments(
            @RequestParam(name = "before", required = false)
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate before,
            @RequestParam(name = "days", defaultValue = "14") int days) {
        return experiments.overview(before, days);
    }
}
