package com.nexora.platform.security;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;

/**
 * Reads the authenticated caller for the current request.
 *
 * <p>The single accessor for identity in the whole codebase. Domain services take a
 * {@link NexoraPrincipal} as a parameter rather than calling this — an explicit parameter is testable
 * and makes the authorization input visible in the method signature. Controllers and guards use this.
 */
public final class CurrentPrincipal {

    private CurrentPrincipal() {
    }

    /** The caller, or {@link NexoraPrincipal#anonymous()} when unauthenticated. Never null. */
    public static NexoraPrincipal get() {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication instanceof NexoraAuthentication nexora) {
            return nexora.getPrincipal();
        }
        return NexoraPrincipal.anonymous();
    }

    /**
     * The caller, or {@code 401}.
     *
     * <p>Used by a handler that is unreachable while anonymous. Reaching the {@code 401} here would
     * mean the filter chain let an anonymous request through to an authenticated route, which the
     * startup coverage check is designed to make impossible — so this is a belt-and-braces guard, not
     * the primary control.
     */
    public static NexoraPrincipal require() {
        NexoraPrincipal principal = get();
        if (principal.isAnonymous()) {
            throw new NexoraException(ErrorCode.UNAUTHENTICATED);
        }
        return principal;
    }

    public static boolean isAuthenticated() {
        return !get().isAnonymous();
    }

    public static void set(NexoraPrincipal principal) {
        SecurityContextHolder.getContext().setAuthentication(new NexoraAuthentication(principal));
    }

    public static void clear() {
        SecurityContextHolder.clearContext();
    }
}
