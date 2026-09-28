package com.nexora.socialgraph.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.domain.InteractionLimitService;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

/**
 * The caller's own temporary interaction limits (brief: "limit interactions", 1-28 days).
 *
 * <p>Under {@code /users/me} because it is a setting on the caller's account, served by {@code socialgraph} because
 * the rule is a graph question — who follows whom, and since when — and the table is {@code socialgraph}'s.
 *
 * <p>Same permission as restrict: both are the owner's own de-escalation controls and neither affects anybody's
 * account but the caller's. Not step-up protected and not rate limited, for the reason blocking is not: a person
 * reaching for this is being piled on right now.
 */
@RestController
@RequestMapping("/api/v1/users/me/interaction-limits")
public class InteractionLimitController {

    private final InteractionLimitService limits;

    public InteractionLimitController(InteractionLimitService limits) {
        this.limits = limits;
    }

    @GetMapping
    @RequiresPermission(Permission.USERS_RESTRICT_WRITE_OWN)
    public InteractionLimitResponse current() {
        return limits.current(CurrentPrincipal.require())
                .map(InteractionLimitResponse::of)
                .orElse(InteractionLimitResponse.OFF);
    }

    /** Turns limits on or replaces them; the duration runs from now. */
    @PutMapping
    @RequiresPermission(Permission.USERS_RESTRICT_WRITE_OWN)
    public InteractionLimitResponse set(@RequestBody(required = false) InteractionLimitRequest request) {
        InteractionLimitRequest body = request == null ? InteractionLimitRequest.DEFAULTS : request;
        return InteractionLimitResponse.of(limits.set(CurrentPrincipal.require(), body.durationDays(),
                body.surfaces() == null ? null : Set.copyOf(body.surfaces()),
                body.nonFollowers(), body.recentFollowers()));
    }

    /** Turns limits off now. Idempotent. */
    @DeleteMapping
    @RequiresPermission(Permission.USERS_RESTRICT_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void clear() {
        limits.clear(CurrentPrincipal.require());
    }

    /**
     * Every field optional.
     *
     * @param durationDays    1-28, default 7
     * @param surfaces        any of {@code COMMENTS}, {@code MESSAGES}, {@code MENTIONS}; default all three
     * @param nonFollowers    limit accounts that don't follow the caller; default true
     * @param recentFollowers limit accounts that followed in the last 7 days; default true
     */
    public record InteractionLimitRequest(Integer durationDays, List<InteractionLimits.Surface> surfaces,
                                          Boolean nonFollowers, Boolean recentFollowers) {
        static final InteractionLimitRequest DEFAULTS = new InteractionLimitRequest(null, null, null, null);
    }

    /**
     * @param active    false when no limit is in force (then every other field is null or false)
     * @param surfaces  sorted, for a stable response
     */
    public record InteractionLimitResponse(boolean active, Instant enabledAt, Instant expiresAt,
                                           List<String> surfaces, boolean nonFollowers,
                                           boolean recentFollowers) {
        static final InteractionLimitResponse OFF =
                new InteractionLimitResponse(false, null, null, List.of(), false, false);

        static InteractionLimitResponse of(InteractionLimitService.Limit limit) {
            TreeSet<String> names = new TreeSet<>();
            limit.surfaces().forEach(surface -> names.add(surface.name()));
            return new InteractionLimitResponse(true, limit.enabledAt(), limit.expiresAt(),
                    List.copyOf(names), limit.nonFollowers(), limit.recentFollowers());
        }
    }
}
