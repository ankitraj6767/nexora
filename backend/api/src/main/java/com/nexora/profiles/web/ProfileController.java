package com.nexora.profiles.web;

import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.profiles.api.ProfileView;
import com.nexora.profiles.domain.ProfileService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Optional;

/**
 * Profile reads and self-edits.
 *
 * <p>The read is {@link PermitAnonymous} with {@code enrichedWhenAuthenticated}: a signed-out reader sees
 * the {@code EVERYONE} projection, and a signed-in one may see more depending on their relationship. The
 * decision is made inside {@code PrivacyDecisionService} in both cases — anonymous is a viewer with no
 * relationships, not a special case with its own code path. That equivalence is what stops the two paths
 * from drifting apart.
 */
@RestController
@RequestMapping("/api/v1/users")
public class ProfileController {

    private final ProfileService profiles;
    private final RateLimiter rateLimiter;

    public ProfileController(ProfileService profiles, RateLimiter rateLimiter) {
        this.profiles = profiles;
        this.rateLimiter = rateLimiter;
    }

    /**
     * Reads a profile by handle.
     *
     * <p>Returns {@code 404} for an account that does not exist and for one that exists but is not visible
     * to this viewer. Identical status, identical body — the whole point of the rule.
     */
    @GetMapping("/{handle}")
    @PermitAnonymous(reason = "Public profiles are readable without an account, which is how a shared "
            + "link works. The privacy gate runs for anonymous viewers exactly as it does for signed-in "
            + "ones; anonymous simply satisfies no relationship.",
            enrichedWhenAuthenticated = true)
    public ProfileView byHandle(@PathVariable String handle) {
        NexoraPrincipal viewer = CurrentPrincipal.get();

        // A read budget rather than a per-second limit. The thing being prevented is bulk harvesting of
        // profiles over hours, which a burst limit does not touch. Fails open: this is anti-scraping, not
        // an authorization control, and denying every profile read because Redis is down would be a
        // self-inflicted outage.
        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_PROFILES,
                viewer.isAnonymous()
                        ? RateLimiter.accountKey("anonymous")
                        : RateLimiter.userKey(viewer.userId()));

        return profiles.byHandle(viewer, handle);
    }

    @GetMapping("/me")
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public ProfileView me() {
        return profiles.own(CurrentPrincipal.require());
    }

    /**
     * Edits the viewer's own profile.
     *
     * <p>Every field is optional and the semantics are three-valued: absent means "leave alone", present
     * with a value means "set", present and empty means "clear". A PATCH that could not express clearing a
     * field would force clients to send the whole object, and a client sending the whole object overwrites
     * whatever another tab changed in the meantime.
     */
    @PatchMapping("/me/profile")
    @RequiresPermission(Permission.USERS_PROFILE_WRITE_OWN)
    public ProfileView updateOwn(@Valid @RequestBody UpdateProfileRequest request) {
        return profiles.update(
                CurrentPrincipal.require(),
                Optional.ofNullable(request.bio()),
                Optional.ofNullable(request.pronouns()),
                Optional.ofNullable(request.locationText()),
                Optional.ofNullable(request.websiteUrl()),
                Optional.ofNullable(request.workplace()),
                Optional.ofNullable(request.education()));
    }

    /**
     * A profile edit.
     *
     * <p>Lengths mirror the database columns. Content rules that need context — a website that must be a
     * plausible URL, a bio that must not be a wall of links — belong in the domain, not here.
     */
    public record UpdateProfileRequest(
            @Size(max = 300) String bio,
            @Size(max = 40) String pronouns,
            @Size(max = 120) String locationText,
            @Size(max = 500) String websiteUrl,
            @Size(max = 120) String workplace,
            @Size(max = 120) String education
    ) {
    }
}
