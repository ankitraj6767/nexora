package com.nexora.platform.security;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * Explicitly marks a handler as reachable without authentication.
 *
 * <p>Deliberately verbose and deliberately requiring a reason. Anonymous access is a decision, not a
 * default, and the {@link #reason()} appears in the endpoint inventory that
 * {@code EndpointAuthorizationCoverageTest} prints — so a reviewer can see the complete list of
 * publicly reachable routes in one place and question any of them.
 *
 * <p>An anonymous handler still runs every other control: rate limiting, input validation, the
 * privacy gate (an anonymous viewer passes only {@code PUBLIC} audience), and the app-version floor.
 * "Anonymous" means unauthenticated, not unguarded.
 *
 * <pre>{@code
 * @PostMapping("/signup")
 * @PermitAnonymous(reason = "Registration is the entry point; response is uniform to prevent enumeration")
 * ResponseEntity<Void> signup(@Valid @RequestBody SignupRequest request) { … }
 * }</pre>
 */
@Target({ElementType.METHOD, ElementType.TYPE})
@Retention(RetentionPolicy.RUNTIME)
@Documented
public @interface PermitAnonymous {

    /** Why this route is safe to expose without authentication. Required. */
    String reason();

    /**
     * True when an authenticated caller gets a richer response than an anonymous one.
     *
     * <p>Public profile and post reads are the examples: anonymous sees the {@code PUBLIC} projection,
     * a signed-in viewer may see more depending on their relationship. Setting this makes the dual
     * behaviour explicit rather than an accident of the handler's implementation.
     */
    boolean enrichedWhenAuthenticated() default false;
}
