package com.nexora.platform.security;

import java.util.Set;

import org.springframework.boot.webmvc.autoconfigure.error.BasicErrorController;

/**
 * Which request handlers belong to a framework rather than to Nexora.
 *
 * <p>Deny-by-default rests on one premise: every handler we own declares its authorization. Spring,
 * Spring Boot and springdoc also contribute handlers, and we cannot annotate a class we do not own —
 * so they need an exemption, and that exemption needs to mean exactly the same thing in both places
 * it is consulted.
 *
 * <h2>Why this class exists</h2>
 * The rule was previously written down twice and the two copies disagreed.
 * {@link EndpointAuthorizationCoverage} exempted {@code org.springdoc} by declaring package, so the
 * application started happily with springdoc's endpoints registered. {@link AuthorizationInterceptor}
 * had no such exemption and denied any handler without a declaration, so every request to the OpenAPI
 * document returned {@code 403} — while a comment in that same method claimed springdoc was already
 * handled. A control asserted in one place and contradicted in another is worse than either
 * behaviour on its own, because the startup log says the surface is fine.
 *
 * <h2>Why by package, not by path</h2>
 * springdoc's route is configuration ({@code springdoc.api-docs.path}, set here to
 * {@code /api/v1/openapi.json}). A path allow-list broad enough to cover it would sit inside the
 * product's own API namespace, where a real endpoint could slip through. Ownership is the property we
 * actually mean, and it cannot be changed by a config file.
 *
 * <h2>Why an allow-list rather than "not com.nexora"</h2>
 * So that a new dependency contributing an endpoint fails startup and forces a decision, instead of
 * being exempted silently by a rule that was never asked about it.
 *
 * <h2>Three consumers now, which is why this is public</h2>
 * It began package-private with two callers in this package. The third is
 * {@code com.nexora.realtime.RealtimeSurfaceGuard}, which refuses to start the WebSocket gateway if any
 * HTTP controller is registered — and immediately needed the same exemption for the same reason, because
 * {@code BasicErrorController} is contributed by auto-configuration and serves {@code /error}. Widening the
 * visibility is the right move rather than copying the package list into the realtime module: a fourth
 * definition of "framework code" is exactly the divergence the class comment above describes.
 *
 * <h2>What still protects these endpoints</h2>
 * Nothing in this class makes anything public that policy wants closed. springdoc is disabled outright
 * by the staging and production profiles ({@code springdoc.api-docs.enabled: false}), so the document
 * exists only where it is wanted — locally and in CI, where a generated client is built from it.
 * Actuator is limited to a fixed endpoint list and reachable only from inside the cluster.
 */
public final class FrameworkOwnedHandlers {

    private static final Set<String> EXEMPT_PACKAGES = Set.of(
            // The OpenAPI document and Swagger UI. Disabled by profile outside local and CI.
            "org.springdoc",
            // Health, metrics, info. Network-restricted and covered by actuator's own security.
            "org.springframework.boot.actuate",
            // Spring MVC's own handlers.
            "org.springframework.web",
            // BasicErrorController, which serves /error. Reached on a container-level error dispatch
            // rather than through a controller, so there is no Nexora method to annotate.
            "org.springframework.boot.autoconfigure.web");

    private FrameworkOwnedHandlers() {
    }

    /** True when the declaring class is framework code, and therefore not ours to declare. */
    public static boolean isFrameworkOwned(Class<?> handlerType) {
        // Boot 4 moved its default error controller; do not exempt its whole new package.
        if (handlerType == BasicErrorController.class) return true;
        String packageName = handlerType.getPackageName();
        return EXEMPT_PACKAGES.stream().anyMatch(packageName::startsWith);
    }
}
