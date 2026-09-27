package com.nexora.admin.web;

import com.nexora.admin.domain.AnnouncementService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.web.RequestContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Platform announcements: staff CRUD under {@code /api/v1/admin/announcements} ({@code admin:announcement:write},
 * held by OPERATIONS_ADMIN, ADMIN and SUPER_ADMIN) and the viewer feed under {@code /api/v1/announcements}.
 */
@RestController
public class AnnouncementController {

    private final AnnouncementService announcements;

    public AnnouncementController(AnnouncementService announcements) {
        this.announcements = announcements;
    }

    // ------------------------------------------------------------------ staff

    /** @param status ACTIVE, SCHEDULED, ENDED or WITHDRAWN; all when absent */
    @GetMapping("/api/v1/admin/announcements")
    @RequiresPermission(Permission.ADMIN_ANNOUNCEMENT_WRITE)
    public Page<AnnouncementService.StaffView> list(
            @RequestParam(name = "status", required = false) String status,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return announcements.list(CurrentPrincipal.require(), status, cursor, limit);
    }

    @GetMapping("/api/v1/admin/announcements/{announcementId}")
    @RequiresPermission(Permission.ADMIN_ANNOUNCEMENT_WRITE)
    public AnnouncementService.StaffView read(@PathVariable UUID announcementId) {
        return announcements.read(announcementId);
    }

    @PostMapping("/api/v1/admin/announcements")
    @RequiresPermission(value = Permission.ADMIN_ANNOUNCEMENT_WRITE, audited = true)
    @ResponseStatus(HttpStatus.CREATED)
    public AnnouncementService.StaffView create(@Valid @RequestBody AnnouncementRequest request) {
        return announcements.create(CurrentPrincipal.require(), request.toDraft());
    }

    /** A partial update: absent fields are unchanged; {@code clearEndsAt: true} makes it open-ended. */
    @PatchMapping("/api/v1/admin/announcements/{announcementId}")
    @RequiresPermission(value = Permission.ADMIN_ANNOUNCEMENT_WRITE, audited = true)
    public AnnouncementService.StaffView update(@PathVariable UUID announcementId,
                                                @Valid @RequestBody AnnouncementPatchRequest request) {
        return announcements.update(CurrentPrincipal.require(), announcementId, request.toDraft());
    }

    /** Withdraws (soft-deletes) an announcement. Idempotent. */
    @DeleteMapping("/api/v1/admin/announcements/{announcementId}")
    @RequiresPermission(value = Permission.ADMIN_ANNOUNCEMENT_WRITE, requiresJustification = true, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void withdraw(@PathVariable UUID announcementId,
                         @RequestHeader(RequestContext.HEADER_JUSTIFICATION) String justification) {
        announcements.withdraw(CurrentPrincipal.require(), announcementId, justification);
    }

    // ------------------------------------------------------------------ viewer

    /**
     * Live announcements for the caller, most severe first, at most 20.
     *
     * <p>Signed in: targeted by platform, the account's country and locale, and without the ones already dismissed.
     * Anonymous: platform and request-locale targeting only.
     */
    @GetMapping("/api/v1/announcements")
    @PermitAnonymous(reason = "Platform notices (maintenance windows, outages) must reach people who are signed out "
            + "or cannot sign in. Read-only, holds no personal data, and anonymous callers never match a "
            + "country-targeted notice.")
    public List<AnnouncementService.ViewerView> live(
            @RequestParam(name = "locale", required = false) String locale,
            HttpServletRequest request) {
        return announcements.forViewer(CurrentPrincipal.isAuthenticated() ? CurrentPrincipal.get() : null,
                RequestContext.platform().orElse(null),
                locale != null ? locale : request.getLocale() == null ? null : request.getLocale().toLanguageTag());
    }

    @PostMapping("/api/v1/announcements/{announcementId}/dismiss")
    @RequiresPermission(Permission.NOTIFICATIONS_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void dismiss(@PathVariable UUID announcementId) {
        announcements.dismiss(CurrentPrincipal.require(), announcementId, null, null);
    }

    // ------------------------------------------------------------------ payloads

    public record TargetRequest(List<@Size(max = 16) String> platforms,
                                List<@Size(max = 2) String> countries,
                                List<@Size(max = 10) String> locales) {
        AnnouncementService.Target toTarget() {
            return new AnnouncementService.Target(platforms, countries, locales);
        }
    }

    /**
     * @param severity    INFO (default), WARNING or CRITICAL
     * @param startsAt    default now
     * @param endsAt      optional; after {@code startsAt}, at most a year later
     * @param dismissible default true; must be false (or absent) for CRITICAL
     */
    public record AnnouncementRequest(@NotBlank @Size(max = 200) String title,
                                      @NotBlank @Size(max = 2000) String body,
                                      @Size(max = 16) String severity,
                                      @Valid TargetRequest target,
                                      Instant startsAt,
                                      Instant endsAt,
                                      Boolean dismissible) {
        AnnouncementService.Draft toDraft() {
            return new AnnouncementService.Draft(title, body, severity, target == null ? null : target.toTarget(),
                    startsAt, endsAt, false, dismissible);
        }
    }

    public record AnnouncementPatchRequest(@Size(max = 200) String title,
                                           @Size(max = 2000) String body,
                                           @Size(max = 16) String severity,
                                           @Valid TargetRequest target,
                                           Instant startsAt,
                                           Instant endsAt,
                                           Boolean clearEndsAt,
                                           Boolean dismissible) {
        AnnouncementService.Draft toDraft() {
            return new AnnouncementService.Draft(title, body, severity, target == null ? null : target.toTarget(),
                    startsAt, endsAt, Boolean.TRUE.equals(clearEndsAt), dismissible);
        }
    }
}
