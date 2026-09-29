package com.nexora.profiles.web;

import com.nexora.platform.error.NexoraException;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.profiles.api.ProfileSummary;
import com.nexora.profiles.api.ProfileView;
import com.nexora.profiles.domain.ProfileService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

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

    /**
     * Ceiling on one batch hydration request.
     *
     * <p>Matched to the largest page any current caller draws, not to a round number: the graph lists
     * default to 50 and cap lower, and the notification tray reads 30. 100 leaves headroom for a page
     * whose rows each name two accounts without letting one call walk a meaningful slice of the graph.
     */
    private static final int MAX_SUMMARY_IDS = 100;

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
     * Resolves user ids to renderable summaries.
     *
     * <p>Exists because almost every list payload in this product carries ids and nothing else, on
     * purpose: {@code socialgraph} returns ids so it need not depend on {@code profiles}, and
     * {@code notifications} stores an {@code actorId} rather than a denormalised copy of a name that
     * would go stale. Both are the right call, and both leave a client holding ids it cannot draw.
     *
     * <p>Before this route existed nothing in the API turned a user id into a name — only
     * {@code /{handle}} and {@code /me} — so the friends list, the block list, both friend-request
     * trays and the notification tray had no way to render a person. The notification tray shipped
     * showing every actor as the literal word "Someone".
     *
     * <h2>Ids the viewer may not see are omitted</h2>
     * The response can be shorter than the request, and a caller must key by {@code userId} rather
     * than by position. A placeholder row would confirm that an id names a real account, which is
     * exactly what the profile gate's {@code 404} exists to withhold for a blocked or private one.
     *
     * <h2>Why this is not anonymous, unlike {@code /{handle}}</h2>
     * A single profile read by handle is how a shared link works, so it has to be public. Bulk
     * id-to-name resolution is not a link — nobody arrives here from the outside — and it is the more
     * useful primitive for correlating a scraped id set with real accounts. Requiring a session gives
     * the abuse controls an account to attribute the traffic to.
     *
     * @param ids at most 100. A larger request is refused rather than silently truncated: a caller that
     *            sent 400 ids and received 100 summaries would render three quarters of its list as
     *            missing and read that as a privacy refusal
     */
    @GetMapping("/summaries")
    @RequiresPermission(Permission.USERS_PROFILE_READ_PUBLIC)
    public List<ProfileSummary> summaries(@RequestParam(name = "ids") List<UUID> ids) {
        if (ids.size() > MAX_SUMMARY_IDS) {
            throw NexoraException.validation("ids", "TOO_MANY",
                    "Request at most " + MAX_SUMMARY_IDS + " accounts at a time.");
        }

        NexoraPrincipal viewer = CurrentPrincipal.require();

        /*
         * Charged per id, not per call.
         *
         * A flat cost of one would make this endpoint strictly cheaper than the per-handle read for the
         * same information — 100 profiles for one token against 100 tokens — which would turn the
         * anti-harvesting budget on `/{handle}` into a formality anybody could route around. The same
         * budget is used deliberately so the two paths draw down one allowance.
         *
         * Fails open for the same reason the profile read does: this is anti-scraping rather than an
         * authorization control, and the privacy gate still runs on every id regardless.
         */
        RateLimiter.Decision decision = rateLimiter.tryConsume(
                RateLimitPolicy.READ_BUDGET_PROFILES,
                RateLimiter.userKey(viewer.userId()),
                ids.size());
        if (!decision.allowed()) {
            throw NexoraException.rateLimited(decision.retryAfter().toSeconds());
        }

        return profiles.summaries(viewer, ids);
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
                Optional.ofNullable(request.displayName()),
                Optional.ofNullable(request.bio()),
                Optional.ofNullable(request.pronouns()),
                Optional.ofNullable(request.locationText()),
                Optional.ofNullable(request.websiteUrl()),
                Optional.ofNullable(request.workplace()),
                Optional.ofNullable(request.education()),
                imageChange(request.avatarMediaId(), request.clearAvatar()),
                imageChange(request.coverMediaId(), request.clearCover()),
                Optional.ofNullable(request.links()).map(list -> list.stream()
                        .map(link -> link == null
                                ? new com.nexora.profiles.domain.ProfileLinkRules.LinkInput(null, null)
                                : new com.nexora.profiles.domain.ProfileLinkRules.LinkInput(link.url(), link.label()))
                        .toList()),
                Optional.ofNullable(request.showBirthYear()));
    }

    private static ProfileService.ImageChange imageChange(java.util.UUID mediaId, Boolean clear) {
        if (Boolean.TRUE.equals(clear)) {
            return ProfileService.ImageChange.CLEAR;
        }
        return mediaId == null ? ProfileService.ImageChange.KEEP : ProfileService.ImageChange.set(mediaId);
    }

    /**
     * A profile edit.
     *
     * <p>Lengths mirror the database columns. Content rules that need context — a website that must be a
     * plausible URL, a bio that must not be a wall of links — belong in the domain, not here.
     */
    public record UpdateProfileRequest(
            /*
             * The name shown beside the handle. Absent leaves it alone; blank is refused (there is no "clear").
             * The real bound — limits.display-name-max-chars code points, no invisible or bidi-control characters —
             * is applied by identity; 200 UTF-16 units here is only a backstop against an absurd payload, since an
             * emoji name is two units per character.
             */
            @Size(max = 200) String displayName,
            @Size(max = 300) String bio,
            @Size(max = 40) String pronouns,
            @Size(max = 120) String locationText,
            @Size(max = 500) String websiteUrl,
            @Size(max = 120) String workplace,
            @Size(max = 120) String education,
            /** An uploaded asset of the caller's own. Absent leaves the avatar alone. */
            java.util.UUID avatarMediaId,
            java.util.UUID coverMediaId,
            /** True removes the image. Distinct from absent, which means "leave alone". */
            Boolean clearAvatar,
            Boolean clearCover,
            /*
             * The profile's links, in order (V1074). Absent leaves them alone; an empty list clears; present replaces
             * the whole list and `websiteUrl` is then ignored. At most five — the bound here is a backstop against an
             * absurd payload, and the domain answers TOO_MANY with the real limit.
             */
            @Size(max = 20) List<@Valid LinkRequest> links,
            /* Whether a visible birthday includes the year. Absent leaves it alone. */
            Boolean showBirthYear
    ) {
    }

    /**
     * One profile link.
     *
     * @param url   absolute http(s); the rule is {@code PublicWebUrls}, shared with a page's website
     * @param label optional, at most 40 characters
     */
    public record LinkRequest(@Size(max = 500) String url, @Size(max = 200) String label) {
    }
}
