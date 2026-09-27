package com.nexora.auth.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.auth.domain.HandleChangeService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Changing one's handle.
 *
 * <p>Authenticated, both routes. Signup already has an anonymous availability check
 * ({@code GET /api/v1/auth/handle-available}); this one answers a different question — "could <em>I</em> move to
 * this handle" — which only makes sense for an account, treats the caller's own confusable variants and released
 * handles as theirs, and reports the cooldown.
 *
 * <p>{@code /users/handles/{handle}/availability} and {@code /users/me/handle} do not collide with
 * {@code /users/{handle}}: both have more path segments.
 */
@RestController
@RequestMapping("/api/v1/users")
public class HandleController {

    private final HandleChangeService handles;

    public HandleController(HandleChangeService handles) {
        this.handles = handles;
    }

    /**
     * Whether the caller could change to this handle. Rate limited per account (30/hour), and reserved handles are
     * reported as {@code TAKEN} exactly as at signup, so the reserved list is not enumerable.
     */
    @GetMapping("/handles/{handle}/availability")
    @RequiresPermission(Permission.USERS_HANDLE_CHANGE_OWN)
    public HandleChangeService.Availability availability(@PathVariable String handle) {
        return handles.availability(CurrentPrincipal.require(), handle);
    }

    /**
     * Changes the caller's handle.
     *
     * <p>Same rules as registration — 3–24 characters, letters, numbers, dots and underscores, no reserved names, no
     * confusable look-alike of an existing handle — plus a cooldown between changes (14 days by default,
     * {@code 422 CONTACT_CHANGE_TOO_SOON} with {@code retryAfterSeconds}) and a hold that keeps a handle somebody just
     * left unavailable to everybody else (30 days). Audited, and the account receives a security alert.
     */
    @PatchMapping("/me/handle")
    @RequiresPermission(value = Permission.USERS_HANDLE_CHANGE_OWN, audited = true)
    public HandleChangeService.Changed change(@Valid @RequestBody ChangeHandleRequest request) {
        return handles.change(CurrentPrincipal.require(), request.handle());
    }

    /** @param handle the new handle; normalised to lower case */
    public record ChangeHandleRequest(@NotBlank @Size(max = 64) String handle) {
    }
}
