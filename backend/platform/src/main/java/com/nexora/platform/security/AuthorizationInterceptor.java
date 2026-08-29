package com.nexora.platform.security;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.web.RequestContext;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.BeanFactory;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.stereotype.Component;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;

import java.time.Clock;
import java.time.Duration;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * The one place an authorization decision is made for an HTTP request.
 *
 * <p>Runs after {@link JwtAuthenticationFilter} has established the principal (or left it anonymous)
 * and evaluates, in order:
 *
 * <ol>
 *   <li>Is the handler declared at all? A handler with no declaration is a bug that already failed
 *       startup ({@link EndpointAuthorizationCoverage}); reaching it here denies rather than allows.</li>
 *   <li>{@link PermitAnonymous} — allow, and stop.</li>
 *   <li>Authentication — {@code 401} when anonymous.</li>
 *   <li>Account state — a banned or deleted account cannot act. A <em>suspended</em> account can still
 *       read and appeal, so state is checked per-capability rather than as a blanket block, and
 *       {@link PermitRestrictedState} keeps the few writes that exist <em>because</em> an account is
 *       restricted reachable.</li>
 *   <li>Staff MFA — a staff role without a second factor in the session is refused.</li>
 *   <li>RBAC — {@link RequiresPermission}.</li>
 *   <li>Step-up recency, when declared.</li>
 *   <li>Justification, when declared.</li>
 *   <li>ABAC — {@link RequiresGuard}, in declaration order, AND-composed.</li>
 * </ol>
 *
 * <p>Ordering matters for the <em>reason</em> recorded, not the outcome. Relationship and block guards
 * are declared first so the logged reason is accurate, matching the visibility algorithm's ordering.
 */
@Component
public class AuthorizationInterceptor implements HandlerInterceptor {

    private static final Logger log = LoggerFactory.getLogger(AuthorizationInterceptor.class);

    private final BeanFactory beanFactory;
    private final Clock clock;
    private final MeterRegistry meterRegistry;

    public AuthorizationInterceptor(BeanFactory beanFactory, Clock clock, MeterRegistry meterRegistry) {
        this.beanFactory = beanFactory;
        this.clock = clock;
        this.meterRegistry = meterRegistry;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if (!(handler instanceof HandlerMethod handlerMethod)) {
            // Static resources and the error dispatcher, which arrive as a ResourceHttpRequestHandler
            // rather than a method. Not our concern.
            return true;
        }

        // Framework-contributed handlers, consulting the same definition EndpointAuthorizationCoverage
        // uses so the two cannot disagree.
        //
        // This check was missing, and its absence is the second occurrence of the exact defect
        // FrameworkOwnedHandlers was written to end. The comment above used to read "Static resources,
        // the error dispatcher, springdoc. Not our concern." — but springdoc's document endpoint is an
        // ordinary @RestController and therefore *is* a HandlerMethod, so it fell straight through to
        // the deny below. Startup reported a clean bill of health, the comment asserted springdoc was
        // handled here, and GET /api/v1/openapi.json returned 403 the whole time. The only thing that
        // surfaced it was `pnpm --filter @nexora/contracts check` failing to fetch the document.
        if (FrameworkOwnedHandlers.isFrameworkOwned(handlerMethod.getBeanType())) {
            record("frameworkOwned", "ALLOWED");
            return true;
        }

        PermitAnonymous permitAnonymous =
                findAnnotation(handlerMethod, PermitAnonymous.class);
        RequiresPermission requiresPermission =
                findAnnotation(handlerMethod, RequiresPermission.class);
        RequiresGuard requiresGuard =
                findAnnotation(handlerMethod, RequiresGuard.class);

        if (permitAnonymous == null && requiresPermission == null && requiresGuard == null) {
            // Startup coverage should have prevented this. If it somehow happens at runtime, deny.
            log.error("Handler {} has no authorization declaration — denying. "
                            + "This should have failed startup.",
                    handlerMethod.getShortLogMessage());
            record("undeclared", "DENIED");
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }

        NexoraPrincipal principal = CurrentPrincipal.get();

        if (permitAnonymous != null) {
            record("anonymous", "ALLOWED");
            return true;
        }

        if (principal.isAnonymous()) {
            record(declarationKey(requiresPermission), "UNAUTHENTICATED");
            throw new NexoraException(ErrorCode.UNAUTHENTICATED);
        }

        checkAccountState(principal, request, handlerMethod);
        checkStaffMfa(principal, handlerMethod, request);

        if (requiresPermission != null) {
            checkPermissions(principal, requiresPermission);
            checkStepUp(principal, requiresPermission);
            checkJustification(requiresPermission, request);
        }

        if (requiresGuard != null) {
            runGuards(principal, requiresGuard, handlerMethod, request);
        }

        record(declarationKey(requiresPermission), "ALLOWED");
        return true;
    }

    // ------------------------------------------------------------------ individual checks

    private void checkAccountState(NexoraPrincipal principal, HttpServletRequest request,
                                   HandlerMethod handlerMethod) {
        NexoraPrincipal.AccountState state = principal.accountState();

        if (!state.canAuthenticate()) {
            // Banned or deleted. The session should already have been revoked; this is the backstop.
            // Deliberately not waivable by @PermitRestrictedState: there is no action a deleted account
            // should be able to take.
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        // A suspended account keeps read access deliberately, so that the appeal right is usable
        // (MODERATION_SYSTEM.md §7 rung 8). Only unsafe methods are refused.
        boolean isWrite = !isSafeMethod(request.getMethod());
        if (isWrite && !state.canWrite()) {
            // Some writes exist *because* the account is restricted — cancelling a pending deletion, filing
            // an appeal. Without the carve-out those routes exist, grant the permission, and refuse the only
            // people who need them. See PermitRestrictedState.
            PermitRestrictedState carveOut = findAnnotation(handlerMethod, PermitRestrictedState.class);
            if (carveOut != null && Arrays.asList(carveOut.value()).contains(state)) {
                // Recorded under its own outcome so the metric shows how often the carve-out is used. A
                // carve-out that never fires is dead; one that fires constantly is a state model that is wrong.
                record("accountState", "ALLOWED_RESTRICTED_STATE");
                return;
            }
            ErrorCode code = state == NexoraPrincipal.AccountState.SUSPENDED
                    ? ErrorCode.ACCOUNT_SUSPENDED
                    : ErrorCode.ACCOUNT_RESTRICTED;
            record("accountState", "DENIED");
            throw new NexoraException(code);
        }
    }

    private void checkStaffMfa(NexoraPrincipal principal, HandlerMethod handlerMethod,
                               HttpServletRequest request) {
        if (!principal.isStaff()) {
            return;
        }

        boolean satisfied = principal.mfaSatisfied();
        boolean needsWebauthn = principal.roles().stream().anyMatch(Role::requiresWebauthn);
        boolean webauthnSatisfied = principal.webauthnSatisfied();

        if (satisfied && (!needsWebauthn || webauthnSatisfied)) {
            return;
        }

        // The route is short of a factor. Before refusing, check whether this is one of the routes by
        // which a factor is obtained — because refusing those is a deadlock, not a control. See
        // PermitStaffFactorEnrolment for the full argument.
        PermitStaffFactorEnrolment carveOut =
                findAnnotation(handlerMethod, PermitStaffFactorEnrolment.class);
        if (carveOut != null) {
            // Logged at WARN rather than DEBUG, and counted under its own outcome. A privileged account
            // enrolling its first factor is a real operational event: it is the one moment at which a
            // stolen password is sufficient for staff access, so it must not be silent. A carve-out that
            // never fires is dead code; one that fires constantly means roles are being granted before
            // factors are enrolled, which is the ordering the runbook exists to prevent.
            log.warn("Staff factor check waived for actor={} route={} (amr satisfied={}, "
                            + "webauthn required={}, webauthn satisfied={}) — {}",
                    principal.userId(), routeOf(request), satisfied, needsWebauthn, webauthnSatisfied,
                    carveOut.because());
            record("staffMfa", "ALLOWED_FACTOR_ENROLMENT");
            return;
        }

        if (!satisfied) {
            record("staffMfa", "DENIED");
            throw new NexoraException(ErrorCode.MFA_REQUIRED);
        }

        record("staffWebauthn", "DENIED");
        throw new NexoraException(ErrorCode.MFA_REQUIRED,
                "This role requires a security key or passkey.");
    }

    /** The matched route template, for a log line. Falls back to the raw URI. */
    private static String routeOf(HttpServletRequest request) {
        Object template = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
        return template instanceof String pattern ? pattern : request.getRequestURI();
    }

    private void checkPermissions(NexoraPrincipal principal, RequiresPermission declaration) {
        String[] required = declaration.value();
        boolean satisfied = declaration.mode() == RequiresPermission.Mode.ANY
                ? principal.hasAnyPermission(required)
                : Arrays.stream(required).allMatch(principal::hasPermission);

        if (!satisfied) {
            log.debug("Permission denied for actor={} required={} mode={}",
                    principal.userId(), Arrays.toString(required), declaration.mode());
            record(declarationKey(declaration), "DENIED");
            // A bare permission failure is a 403: the route's existence is not itself a secret.
            // Where existence IS a secret, a guard returns DENY_NOT_FOUND and produces a 404 instead.
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
    }

    private void checkStepUp(NexoraPrincipal principal, RequiresPermission declaration) {
        if (declaration.stepUpMinutes() <= 0) {
            return;
        }
        Duration window = Duration.ofMinutes(declaration.stepUpMinutes());
        if (!principal.steppedUpWithin(window, clock.instant())) {
            record(declarationKey(declaration), "STEP_UP_REQUIRED");
            throw new NexoraException(ErrorCode.STEP_UP_REQUIRED);
        }
    }

    private void checkJustification(RequiresPermission declaration, HttpServletRequest request) {
        if (!declaration.requiresJustification()) {
            return;
        }
        String justification = request.getHeader(RequestContext.HEADER_JUSTIFICATION);
        if (justification == null || justification.strip().length() < 20) {
            record(declarationKey(declaration), "JUSTIFICATION_REQUIRED");
            throw new NexoraException(ErrorCode.JUSTIFICATION_REQUIRED);
        }
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private void runGuards(NexoraPrincipal principal,
                           RequiresGuard declaration,
                           HandlerMethod handlerMethod,
                           HttpServletRequest request) {
        GuardContext context = buildContext(handlerMethod, request);

        for (Class<? extends Guard> guardClass : declaration.value()) {
            Guard guard = beanFactory.getBean(guardClass);
            Guard.Decision decision = guard.evaluateFromContext(principal, context);

            if (decision.isDenied()) {
                log.debug("Guard {} denied actor={} route={} reason={}",
                        guard.guardName(), principal.userId(), context.routeTemplate(),
                        decision.reason());
                meterRegistry.counter("nexora_authz_guard_denials_total",
                        "guard", guard.guardName(),
                        "outcome", decision.outcome().name()).increment();

                ErrorCode code = decision.errorCode() != null
                        ? decision.errorCode()
                        : decision.outcome() == Guard.Decision.Outcome.DENY_NOT_FOUND
                                ? ErrorCode.NOT_FOUND
                                : ErrorCode.FORBIDDEN;
                throw new NexoraException(code);
            }
        }
    }

    @SuppressWarnings("unchecked")
    private GuardContext buildContext(HandlerMethod handlerMethod, HttpServletRequest request) {
        Map<String, String> pathVariables =
                (Map<String, String>) request.getAttribute(HandlerMapping.URI_TEMPLATE_VARIABLES_ATTRIBUTE);

        Map<String, String> queryParams = new LinkedHashMap<>();
        request.getParameterMap().forEach((key, values) -> {
            if (values != null && values.length > 0) {
                queryParams.put(key, values[0]);
            }
        });

        String routeTemplate = Optional.ofNullable(
                        (String) request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE))
                .orElseGet(request::getRequestURI);

        return new GuardContext(
                pathVariables == null ? Map.of() : Map.copyOf(pathVariables),
                Map.copyOf(queryParams),
                request.getMethod(),
                routeTemplate,
                request.getHeader(RequestContext.HEADER_JUSTIFICATION),
                clock);
    }

    // ------------------------------------------------------------------ helpers

    private static <A extends java.lang.annotation.Annotation> A findAnnotation(
            HandlerMethod handlerMethod, Class<A> type) {
        A onMethod = AnnotatedElementUtils.findMergedAnnotation(handlerMethod.getMethod(), type);
        if (onMethod != null) {
            return onMethod;
        }
        return AnnotatedElementUtils.findMergedAnnotation(handlerMethod.getBeanType(), type);
    }

    private static boolean isSafeMethod(String method) {
        return "GET".equals(method) || "HEAD".equals(method) || "OPTIONS".equals(method);
    }

    private static String declarationKey(RequiresPermission declaration) {
        return declaration == null || declaration.value().length == 0
                ? "unspecified"
                : declaration.value()[0];
    }

    private void record(String permission, String outcome) {
        Counter.builder("nexora_authz_decisions_total")
                .tag("permission", permission)
                .tag("outcome", outcome)
                .register(meterRegistry)
                .increment();
    }
}
