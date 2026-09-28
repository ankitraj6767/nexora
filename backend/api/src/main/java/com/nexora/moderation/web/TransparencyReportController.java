package com.nexora.moderation.web;

import com.nexora.moderation.domain.TransparencyReportService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;
import java.util.UUID;

/**
 * Transparency reports: the staff routes that generate and publish them, and the public routes that serve the
 * published ones. Every figure is an aggregate with small cells suppressed — see {@code TransparencyStatistics}.
 */
@RestController
public class TransparencyReportController {

    private final TransparencyReportService reports;

    public TransparencyReportController(TransparencyReportService reports) {
        this.reports = reports;
    }

    // ------------------------------------------------------------------ staff

    /** Generates and stores a draft for a completed period. Both dates inclusive, UTC. */
    @PostMapping("/api/v1/admin/transparency-reports")
    @RequiresPermission(value = Permission.ADMIN_TRANSPARENCY_REPORT_WRITE, audited = true)
    @ResponseStatus(HttpStatus.CREATED)
    public TransparencyReportService.StaffView generate(@Valid @RequestBody GenerateRequest request) {
        return reports.generate(CurrentPrincipal.require(), request.periodStart(), request.periodEnd());
    }

    /** Drafts and published reports, newest first. */
    @GetMapping("/api/v1/admin/transparency-reports")
    @RequiresPermission(Permission.ADMIN_TRANSPARENCY_REPORT_WRITE)
    public Page<TransparencyReportService.StaffSummary> list(
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return reports.list(CurrentPrincipal.require(), cursor, limit);
    }

    @GetMapping("/api/v1/admin/transparency-reports/{reportId}")
    @RequiresPermission(Permission.ADMIN_TRANSPARENCY_REPORT_WRITE)
    public TransparencyReportService.StaffView read(@PathVariable UUID reportId) {
        return reports.read(reportId);
    }

    /** Makes a draft public. Idempotent. */
    @PostMapping("/api/v1/admin/transparency-reports/{reportId}/publish")
    @RequiresPermission(value = Permission.ADMIN_TRANSPARENCY_REPORT_WRITE, audited = true)
    public TransparencyReportService.StaffView publish(@PathVariable UUID reportId) {
        return reports.publish(CurrentPrincipal.require(), reportId);
    }

    // ------------------------------------------------------------------ public

    @GetMapping("/api/v1/transparency/reports")
    @PermitAnonymous(reason = "Published transparency reports are public by design. Aggregate counts only, every "
            + "cell under 10 suppressed, drafts never listed, and no staff identity in the response.")
    public Page<TransparencyReportService.PublicSummary> published(
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return reports.listPublished(cursor, limit);
    }

    @GetMapping("/api/v1/transparency/reports/{reportId}")
    @PermitAnonymous(reason = "A published transparency report is public by design. Aggregate counts only, small "
            + "cells suppressed; a draft answers 404 exactly like an unknown id.")
    public TransparencyReportService.PublicView publishedReport(@PathVariable UUID reportId) {
        return reports.readPublished(reportId);
    }

    /** @param periodStart first day, inclusive; @param periodEnd last day, inclusive, before today (UTC) */
    public record GenerateRequest(@NotNull LocalDate periodStart, @NotNull LocalDate periodEnd) {
    }
}
