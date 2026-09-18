package com.nexora.platform.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.lang.NonNull;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

import java.util.List;

/**
 * Invokes every {@link AuthenticatedRequestSignal} once the caller is known.
 *
 * <p>Registered by {@code WebMvcConfiguration} immediately after
 * {@link com.nexora.platform.security.AuthorizationInterceptor}, which is the whole reason it exists — see
 * {@link AuthenticatedRequestSignal} for why module-owned interceptors are the wrong place for this.
 *
 * <p>A no-op when no module contributes a signal, which is the case in {@code platform}'s own tests and in any
 * deployment that has not enabled one. {@link #hasSignals()} exists so a test can assert the wiring rather than
 * inferring it from behaviour.
 */
@Component
public class PostAuthorizationSignalInterceptor implements HandlerInterceptor {

    private static final Logger log =
            LoggerFactory.getLogger(PostAuthorizationSignalInterceptor.class);

    private final List<AuthenticatedRequestSignal> signals;

    public PostAuthorizationSignalInterceptor(List<AuthenticatedRequestSignal> signals) {
        this.signals = List.copyOf(signals);
    }

    /**
     * Always returns true.
     *
     * <p>A signal cannot refuse a request, and a signal that throws does not either. Both are deliberate: this
     * runs for every authenticated request on every route, so giving it the power to fail one would make an
     * advisory feature into a single point of failure spanning the whole API.
     */
    @Override
    public boolean preHandle(@NonNull HttpServletRequest request,
                            @NonNull HttpServletResponse response,
                            @NonNull Object handler) {
        if (signals.isEmpty()) {
            return true;
        }
        NexoraPrincipal principal = CurrentPrincipal.get();
        if (principal == null || principal.isAnonymous()) {
            return true;
        }
        for (AuthenticatedRequestSignal signal : signals) {
            try {
                signal.observe(request, principal);
            } catch (RuntimeException e) {
                // Per the interface contract. Logged at warn rather than swallowed silently, because a signal
                // that throws on every request is broken and the log is the only place that will say so.
                log.warn("Request signal {} failed and was ignored: {}",
                        signal.getClass().getSimpleName(), e.toString());
            }
        }
        return true;
    }

    /** Whether any module contributed a signal. For wiring assertions. */
    public boolean hasSignals() {
        return !signals.isEmpty();
    }
}
