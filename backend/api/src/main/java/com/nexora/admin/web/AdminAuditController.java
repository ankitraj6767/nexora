package com.nexora.admin.web;

import com.nexora.admin.api.AdminAuditTrail;
import com.nexora.admin.domain.AdminDashboardService;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Reading the audit trail, verifying its integrity, and the operations dashboard.
 *
 * <h2>Reading the trail is separated from being recorded in it</h2>
 * {@code audit:log:search} is held by {@code SENIOR_MODERATOR}, {@code ADMIN} and {@code SUPER_ADMIN} — and
 * deliberately <b>not</b> by {@code MODERATOR}, whose actions make up most of what the trail contains. The
 * people whose work is recorded should not be the people who can search the record of it.
 *
 * <p>{@code audit:log:search} rather than {@code audit:log:read}, and the two are not interchangeable even
 * though every role currently holds both: this endpoint takes filters and paginates, which is a search. If a
 * role is ever granted read without search, it should get an endpoint that returns one row by id rather than
 * this one with a widened declaration.
 *
 * <h2>The chain verifier is new, and it is the point of the chain</h2>
 * {@code security_audit_event} has carried {@code prev_hash} and {@code row_hash} since the audit writer was
 * built, computed on every single write and read by nothing. That is the least useful state for a
 * tamper-evidence mechanism: the cost was being paid every time and no evidence was ever collected.
 * {@code POST /audit/verify} walks the chain.
 *
 * <p>Its response includes {@code headProtected: false}, which is not a bug to be fixed in the client. The
 * chain has no head known independently of the database being checked, so verification cannot detect rows
 * removed from the end of a shard. Reporting that alongside a pass is the difference between evidence and
 * reassurance.
 */
@RestController
@RequestMapping("/api/v1/admin")
public class AdminAuditController {

    private final AdminAuditTrail audit;
    private final AdminDashboardService dashboard;

    public AdminAuditController(AdminAuditTrail audit, AdminDashboardService dashboard) {
        this.audit = audit;
        this.dashboard = dashboard;
    }

    /**
     * Searches the audit trail, newest first.
     *
     * <p>{@code action} matches exactly rather than by pattern. A pattern would let one request sweep the
     * whole table, and the point of gating this is that reading the trail is a bounded, attributable action
     * rather than a bulk export.
     *
     * @param before exclusive timestamp boundary for legacy clients, or the last row's time for an exact tuple
     * @param beforeId optional last row's id, paired with {@code before} to continue through timestamp ties
     */
    @GetMapping("/audit")
    @RequiresPermission(value = Permission.AUDIT_LOG_SEARCH, audited = true)
    public List<AdminAuditTrail.AuditEntry> search(
            @RequestParam(name = "actorId", required = false) UUID actorId,
            @RequestParam(name = "targetUserId", required = false) UUID targetUserId,
            @RequestParam(name = "action", required = false) String action,
            @RequestParam(name = "from", required = false) Instant from,
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "beforeId", required = false) UUID beforeId,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return audit.search(actorId, targetUserId, action, from, before, beforeId, limit);
    }

    /**
     * Verifies the hash chain.
     *
     * <p>A {@code POST} despite being read-only, because it is expensive: with no window it walks every row
     * in every shard and recomputes a SHA-256 per row. Making it a {@code GET} would invite a client to
     * poll it, and a browser to prefetch it.
     *
     * @param from optional lower bound. Omit it for the only run that anchors at genesis — a windowed
     *             verification has to trust its first row, because starting mid-chain means the correct
     *             predecessor is whatever the previous row says it is
     */
    @PostMapping("/audit/verify")
    @RequiresPermission(value = Permission.AUDIT_INTEGRITY_VERIFY, audited = true)
    public AdminAuditTrail.ChainVerification verify(
            @RequestParam(name = "from", required = false) Instant from,
            @RequestParam(name = "to", required = false) Instant to) {
        return audit.verifyChain(from, to);
    }

    /**
     * The operations dashboard.
     *
     * <p>Account figures only, computed live and flagged per figure in {@code metricSources}. The analytics rollup
     * ({@code analytics_daily_metric}) is written, but it holds event-derived metrics rather than account state, and
     * those are served by the analytics routes; {@code caveats} says which is where.
     */
    @GetMapping("/dashboard")
    @RequiresPermission(Permission.ANALYTICS_DASHBOARD_READ)
    public AdminDashboardService.Overview dashboard() {
        return dashboard.overview();
    }
}
