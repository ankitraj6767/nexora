package com.nexora.platform.web;

import com.nexora.platform.i18n.LocaleNegotiator;
import com.nexora.platform.idempotency.IdempotencyInterceptor;
import com.nexora.platform.security.AuthorizationInterceptor;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.audit.AuditEnforcementInterceptor;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.MethodParameter;
import org.springframework.lang.NonNull;
import org.springframework.web.bind.support.WebDataBinderFactory;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.method.support.ModelAndViewContainer;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.util.List;

/**
 * Registers the MVC interceptors and the {@link NexoraPrincipal} argument resolver.
 *
 * <p>Both interceptors are registered for {@code /**} with no exclusions. Excluding a path here would
 * create a second, easily-forgotten place where authorization does not run — the interceptor itself
 * decides what is public, based on {@link com.nexora.platform.security.PermitAnonymous}, so there is
 * exactly one source of that truth.
 */
@Configuration
public class WebMvcConfiguration implements WebMvcConfigurer {

    private final AuthorizationInterceptor authorizationInterceptor;
    private final AuditEnforcementInterceptor auditEnforcementInterceptor;
    private final PostAuthorizationSignalInterceptor signalInterceptor;
    private final IdempotencyInterceptor idempotencyInterceptor;

    public WebMvcConfiguration(AuthorizationInterceptor authorizationInterceptor,
                               AuditEnforcementInterceptor auditEnforcementInterceptor,
                               PostAuthorizationSignalInterceptor signalInterceptor,
                               IdempotencyInterceptor idempotencyInterceptor) {
        this.authorizationInterceptor = authorizationInterceptor;
        this.auditEnforcementInterceptor = auditEnforcementInterceptor;
        this.signalInterceptor = signalInterceptor;
        this.idempotencyInterceptor = idempotencyInterceptor;
    }

    /**
     * Order is positional and load-bearing.
     *
     * <p>Authorization runs first so that a request about to be refused for authentication, permission or
     * account state never claims an idempotency key — and so the actor id that scopes an idempotency entry
     * is known by the time it is needed. Reversing these two would mean an unauthenticated caller could
     * occupy a key, and that a refused request would leave a claim behind for its whole TTL.
     *
     * <p>{@link com.nexora.platform.security.audit.AuditEnforcementInterceptor} runs second, so that an
     * expectation is registered only for a request that has already survived every authorization check — an
     * audited route that is about to answer {@code 403} must not be recorded as an access, and must not be
     * counted as a route that failed to audit itself.
     *
     * <p>{@link PostAuthorizationSignalInterceptor} sits after those, and its position is equally deliberate.
     * After authorization, because a signal about the caller needs the caller resolved — a module registering its
     * own interceptor would land on whichever side of authorization two configuration classes' precedence
     * happened to put it, and the wrong side is silent rather than broken. Before idempotency, because a signal
     * is a side effect of the request arriving rather than of the handler running, and a replayed request whose
     * response is served from the idempotency store should still have its headers observed.
     */
    @Override
    public void addInterceptors(@NonNull InterceptorRegistry registry) {
        registry.addInterceptor(authorizationInterceptor).addPathPatterns("/**");
        registry.addInterceptor(auditEnforcementInterceptor).addPathPatterns("/**");
        registry.addInterceptor(signalInterceptor).addPathPatterns("/**");
        registry.addInterceptor(idempotencyInterceptor).addPathPatterns("/**");
    }

    /**
     * Lets a controller declare {@code NexoraPrincipal principal} as a parameter.
     *
     * <p>Preferred over calling {@link CurrentPrincipal#get()} inside a handler, because the parameter
     * makes the authorization input visible in the signature — and a reviewer scanning a controller can
     * see at a glance which handlers care about identity.
     */
    @Override
    public void addArgumentResolvers(@NonNull List<HandlerMethodArgumentResolver> resolvers) {
        resolvers.add(new PrincipalArgumentResolver());
    }

    private static final class PrincipalArgumentResolver implements HandlerMethodArgumentResolver {

        @Override
        public boolean supportsParameter(@NonNull MethodParameter parameter) {
            return NexoraPrincipal.class.equals(parameter.getParameterType());
        }

        /**
         * Returns the anonymous principal rather than {@code null} for an unauthenticated caller, so a
         * handler on a {@code @PermitAnonymous} route never has to null-check and can never
         * accidentally NPE its way past a check.
         */
        @Override
        public NexoraPrincipal resolveArgument(@NonNull MethodParameter parameter,
                                               ModelAndViewContainer mavContainer,
                                               @NonNull NativeWebRequest webRequest,
                                               WebDataBinderFactory binderFactory) {
            return CurrentPrincipal.get();
        }
    }

    /**
     * Locale negotiation for error and notification copy.
     *
     * <p>{@code Accept-Language} is honoured for anonymous callers; for an authenticated user the
     * account's stored locale wins, because a person's language preference should not change because
     * they borrowed someone's browser.
     *
     * <p>This was an {@code AcceptHeaderLocaleResolver} carrying the paragraph above, which it could
     * not implement — such a resolver never sees a principal, so the account preference had never once
     * been honoured while the comment said it was. {@link LocaleNegotiator} implements the documented
     * order, and the supported set now comes from {@link com.nexora.platform.i18n.SupportedLocale}
     * rather than being listed a second time here where it could drift from the bundles on disk.
     */
    @org.springframework.context.annotation.Bean
    public org.springframework.web.servlet.LocaleResolver localeResolver() {
        return new LocaleNegotiator();
    }
}
