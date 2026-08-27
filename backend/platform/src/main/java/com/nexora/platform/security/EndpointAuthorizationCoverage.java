package com.nexora.platform.security;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.stereotype.Component;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.mvc.method.RequestMappingInfo;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * Deny by default, enforced by refusing to start.
 *
 * <p>Walks every request mapping at startup and asserts that each handler declares
 * {@link PermitAnonymous}, {@link RequiresPermission}, or {@link RequiresGuard}. A handler with none
 * of them throws, and the application does not come up.
 *
 * <p>The reason this is a startup check rather than only a test: a test can be skipped, quarantined,
 * or run on a stale classpath. A process that will not boot cannot be worked around. This is the
 * single most valuable control in the codebase, because the most common authorization bug in any
 * system is not a wrong check — it is a missing one.
 *
 * <p>{@code EndpointAuthorizationCoverageTest} asserts the same property in CI so a developer sees the
 * failure in seconds rather than at deploy time. Both exist on purpose.
 *
 * <p>Also logs the complete endpoint inventory at startup, including every anonymous route and its
 * declared reason, so the publicly reachable surface is auditable from a log line rather than by
 * reading every controller.
 */
@Component
public class EndpointAuthorizationCoverage implements ApplicationListener<ApplicationReadyEvent> {

    private static final Logger log = LoggerFactory.getLogger(EndpointAuthorizationCoverage.class);

    /**
     * Paths outside the product API that Spring contributes and we do not annotate: actuator
     * endpoints (protected at the network layer and by actuator's own security) and springdoc, which
     * is disabled in production.
     */
    private static final Set<String> EXEMPT_PATH_PREFIXES = Set.of(
            "/actuator", "/v3/api-docs", "/swagger-ui", "/error");

    /**
     * Framework-owned handlers, exempted by <em>declaring package</em> rather than by path.
     *
     * <p>Path-based exemption is not sufficient: springdoc's route is configurable
     * ({@code springdoc.api-docs.path}), and ours is {@code /api/v1/openapi.json}, which no sensible
     * path allow-list would cover without also risking a real endpoint slipping through. Exempting by
     * owner is precise — we cannot annotate a class we do not own, and we can be certain that every
     * handler in {@code com.nexora} is ours to declare.
     *
     * <p>These endpoints are not unprotected: springdoc is disabled outright in staging and production
     * by the profile, and actuator is restricted to a fixed endpoint list and reachable only from
     * inside the cluster.
     */
    private static final Set<String> EXEMPT_HANDLER_PACKAGES = Set.of(
            "org.springdoc",
            "org.springframework.boot.actuate",
            "org.springframework.web");

    private final RequestMappingHandlerMapping handlerMapping;

    /**
     * Qualified explicitly.
     *
     * <p>Actuator contributes a second {@code RequestMappingHandlerMapping}
     * ({@code controllerEndpointHandlerMapping}) for its own endpoints. We want the application's
     * mapping — actuator routes are exempt from this check and are protected at the network layer plus
     * by actuator's own security.
     */
    public EndpointAuthorizationCoverage(
            @org.springframework.beans.factory.annotation.Qualifier("requestMappingHandlerMapping")
            RequestMappingHandlerMapping handlerMapping) {
        this.handlerMapping = handlerMapping;
    }

    @Override
    public void onApplicationEvent(ApplicationReadyEvent event) {
        List<String> undeclared = new ArrayList<>();
        Set<String> anonymousRoutes = new TreeSet<>();
        int declared = 0;

        Map<RequestMappingInfo, HandlerMethod> mappings = handlerMapping.getHandlerMethods();

        for (Map.Entry<RequestMappingInfo, HandlerMethod> entry : mappings.entrySet()) {
            RequestMappingInfo info = entry.getKey();
            HandlerMethod handler = entry.getValue();

            String route = describe(info);
            Method method = handler.getMethod();
            Class<?> type = handler.getBeanType();

            if (isExempt(route) || isFrameworkOwned(type)) {
                continue;
            }

            PermitAnonymous anonymous = merged(method, type, PermitAnonymous.class);
            RequiresPermission permission = merged(method, type, RequiresPermission.class);
            RequiresGuard guard = merged(method, type, RequiresGuard.class);

            if (anonymous == null && permission == null && guard == null) {
                undeclared.add("%s  ->  %s.%s"
                        .formatted(route, type.getSimpleName(), method.getName()));
                continue;
            }

            declared++;

            if (anonymous != null) {
                anonymousRoutes.add("%s  (%s)".formatted(route, anonymous.reason()));

                if (permission != null) {
                    // Both is contradictory and almost certainly a mistake made while changing a
                    // route from public to protected.
                    undeclared.add(("%s declares BOTH @PermitAnonymous and @RequiresPermission. "
                            + "Choose one.").formatted(route));
                }
            }
        }

        if (!undeclared.isEmpty()) {
            undeclared.sort(Comparator.naturalOrder());
            String message = """
                    Refusing to start: %d endpoint(s) have no authorization declaration.

                    Every @RestController method must declare exactly one of:
                      @PermitAnonymous(reason = "...")   - deliberately public
                      @RequiresPermission(...)           - RBAC
                      @RequiresGuard({...})              - ABAC (usually alongside @RequiresPermission)

                    Offending handlers:
                      - %s
                    """.formatted(undeclared.size(), String.join("\n  - ", undeclared));
            log.error(message);
            throw new IllegalStateException(message);
        }

        log.info("Authorization coverage verified: {} endpoint(s) declared, {} anonymous.",
                declared, anonymousRoutes.size());

        if (!anonymousRoutes.isEmpty()) {
            log.info("Publicly reachable routes:\n  - {}", String.join("\n  - ", anonymousRoutes));
        }
    }

    private static <A extends java.lang.annotation.Annotation> A merged(
            Method method, Class<?> type, Class<A> annotation) {
        A onMethod = AnnotatedElementUtils.findMergedAnnotation(method, annotation);
        return onMethod != null ? onMethod : AnnotatedElementUtils.findMergedAnnotation(type, annotation);
    }

    private static boolean isExempt(String route) {
        return EXEMPT_PATH_PREFIXES.stream().anyMatch(route::contains);
    }

    /**
     * True for a handler declared outside {@code com.nexora}.
     *
     * <p>Checked against an explicit allow-list of framework packages rather than "not com.nexora", so
     * that a third-party library contributing an endpoint is a build failure demanding a decision rather
     * than a silent exemption.
     */
    private static boolean isFrameworkOwned(Class<?> handlerType) {
        String packageName = handlerType.getPackageName();
        return EXEMPT_HANDLER_PACKAGES.stream().anyMatch(packageName::startsWith);
    }

    private static String describe(RequestMappingInfo info) {
        String methods = info.getMethodsCondition().getMethods().isEmpty()
                ? "ANY"
                : info.getMethodsCondition().getMethods().stream()
                        .map(Enum::name)
                        .sorted()
                        .reduce((a, b) -> a + "|" + b)
                        .orElse("ANY");

        String patterns = info.getPathPatternsCondition() != null
                ? info.getPathPatternsCondition().getPatternValues().stream()
                        .sorted()
                        .reduce((a, b) -> a + "," + b)
                        .orElse("?")
                : String.valueOf(info.getPatternValues());

        return methods + " " + patterns;
    }
}
