package com.nexora.admin.web;

import com.nexora.admin.domain.IncidentService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.UUID;

/**
 * The system incident log under {@code /api/v1/admin/incidents}.
 *
 * <p>Reads need {@code admin:incident:read}, which every staff role holds; writes need {@code admin:incident:write}
 * ({@code OPERATIONS_ADMIN}, {@code ADMIN}, {@code SUPER_ADMIN}) and are audited with the state before and after.
 * There is no delete: see {@link IncidentService}.
 */
@RestController
public class IncidentController {

    private final IncidentService incidents;

    public IncidentController(IncidentService incidents) {
        this.incidents = incidents;
    }

    /** @param status OPEN, MITIGATED, RESOLVED or UNRESOLVED; all when absent. Newest start first. */
    @GetMapping("/api/v1/admin/incidents")
    @RequiresPermission(Permission.ADMIN_INCIDENT_READ)
    public Page<IncidentService.View> list(
            @RequestParam(name = "status", required = false) String status,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return incidents.list(CurrentPrincipal.require(), status, cursor, limit);
    }

    /** Unresolved counts, for the overview: {@code {open, mitigated, bySeverity}}. */
    @GetMapping("/api/v1/admin/incidents/summary")
    @RequiresPermission(Permission.ADMIN_INCIDENT_READ)
    public IncidentService.Summary summary() {
        return incidents.summary();
    }

    @GetMapping("/api/v1/admin/incidents/{incidentId}")
    @RequiresPermission(Permission.ADMIN_INCIDENT_READ)
    public IncidentService.View read(@PathVariable UUID incidentId) {
        return incidents.read(incidentId);
    }

    @PostMapping("/api/v1/admin/incidents")
    @RequiresPermission(value = Permission.ADMIN_INCIDENT_WRITE, audited = true)
    @ResponseStatus(HttpStatus.CREATED)
    public IncidentService.View create(@Valid @RequestBody IncidentRequest request) {
        return incidents.create(CurrentPrincipal.require(), new IncidentService.Draft(request.title(),
                request.severity(), request.startedAt(), request.summary(), request.runbookId()));
    }

    /** A partial update. Moving {@code status} stamps or clears the mitigation and resolution times. */
    @PatchMapping("/api/v1/admin/incidents/{incidentId}")
    @RequiresPermission(value = Permission.ADMIN_INCIDENT_WRITE, audited = true)
    public IncidentService.View update(@PathVariable UUID incidentId,
                                       @Valid @RequestBody IncidentPatchRequest request) {
        return incidents.update(CurrentPrincipal.require(), incidentId, new IncidentService.Patch(request.title(),
                request.severity(), request.status(), request.startedAt(), request.summary(), request.runbookId(),
                Boolean.TRUE.equals(request.clearRunbook())));
    }

    /**
     * @param severity  SEV1 to SEV4
     * @param startedAt default now; never in the future
     * @param runbookId optional, {@code RB-NN}
     */
    public record IncidentRequest(@NotBlank @Size(max = 200) String title,
                                  @NotBlank @Size(max = 4) String severity,
                                  Instant startedAt,
                                  @Size(max = 4000) String summary,
                                  @Size(max = 8) String runbookId) {
    }

    /** Absent fields are unchanged; a blank {@code summary} clears it; {@code clearRunbook: true} removes the link. */
    public record IncidentPatchRequest(@Size(max = 200) String title,
                                       @Size(max = 4) String severity,
                                       @Size(max = 16) String status,
                                       Instant startedAt,
                                       @Size(max = 4000) String summary,
                                       @Size(max = 8) String runbookId,
                                       Boolean clearRunbook) {
    }
}
