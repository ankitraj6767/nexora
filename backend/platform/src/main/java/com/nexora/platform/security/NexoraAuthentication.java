package com.nexora.platform.security;

import org.springframework.security.authentication.AbstractAuthenticationToken;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;

import java.util.Collection;
import java.util.List;

/**
 * Adapts {@link NexoraPrincipal} to Spring Security's {@code Authentication}.
 *
 * <p>Only an adapter. All real authorization is decided by {@link AuthorizationInterceptor} against
 * {@link RequiresPermission} and {@link RequiresGuard}. Authorities are populated so that Spring's own
 * machinery (and any future {@code @PreAuthorize}) has something coherent to look at, but nothing in
 * Nexora depends on them for a decision — mapping our two-layer model onto authority strings would
 * lose the ABAC half entirely.
 */
public final class NexoraAuthentication extends AbstractAuthenticationToken {

    private final NexoraPrincipal principal;

    public NexoraAuthentication(NexoraPrincipal principal) {
        super(toAuthorities(principal));
        this.principal = principal;
        // Safe despite being called from a constructor: the class is final, so there is no subclass
        // whose state could still be uninitialised.
        super.setAuthenticated(!principal.isAnonymous());
    }

    @Override
    public Object getCredentials() {
        // The bearer token is intentionally not retained. Nothing downstream needs it, and holding it
        // means it can leak into a log line or a serialised security context.
        return null;
    }

    @Override
    public NexoraPrincipal getPrincipal() {
        return principal;
    }

    @Override
    public String getName() {
        return principal.isAnonymous() ? "anonymous" : principal.userId().toString();
    }

    private static Collection<GrantedAuthority> toAuthorities(NexoraPrincipal principal) {
        if (principal.isAnonymous()) {
            return List.of();
        }
        return principal.roles().stream()
                .map(role -> (GrantedAuthority) new SimpleGrantedAuthority("ROLE_" + role.name()))
                .toList();
    }
}
