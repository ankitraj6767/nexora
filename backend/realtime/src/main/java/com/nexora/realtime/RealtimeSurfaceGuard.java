package com.nexora.realtime;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import com.nexora.platform.security.FrameworkOwnedHandlers;
import org.springframework.context.ApplicationContext;
import org.springframework.context.event.ContextRefreshedEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.stereotype.Controller;

import java.util.List;
import java.util.Map;

/**
 * Refuses to start if this process would serve anything other than {@code /ws}.
 *
 * <h2>Why an assertion and not just careful configuration</h2>
 * Because careful configuration was not enough, and the way it failed is instructive. This module depends on
 * {@code nexora-api} — it must, because frames call the same {@code messaging} services the REST endpoints do
 * — which puts roughly forty {@code @RestController} classes on the classpath.
 * {@link com.nexora.NexoraRealtimeApplication} excludes them from its component scan by annotation, and that
 * exclusion works.
 *
 * <p>It is also not sufficient. {@code PlatformConfiguration}, which every deployable imports to get the shared
 * kernel, carries its own unfiltered {@code @ComponentScan("com.nexora.platform")}. A controller that lives in
 * that package — one did — is registered through the kernel's scan, where this module's exclusion has no
 * reach. The gateway served {@code /api/v1/meta/status}, {@code /api/v1/meta/config} and
 * {@code /api/v1/openapi.json} while its own javadoc promised it served {@code /ws} and nothing else, and the
 * only reason that was discovered is that a smoke test asked.
 *
 * <p>So the promise is checked rather than configured. The configuration is still there and is still the
 * mechanism; this is the thing that notices when a future nested scan, a new starter's auto-configuration or a
 * misplaced class routes around it. It is the same shape as
 * {@code EndpointAuthorizationCoverage}, which refuses to start the API when a handler lacks an authorization
 * declaration: an invariant worth stating is an invariant worth failing startup over.
 *
 * <h2>Failing startup rather than removing the beans</h2>
 * A {@code BeanDefinitionRegistryPostProcessor} could delete the offending definitions and let the process
 * run. That was rejected: silently deleting a bean somebody deliberately added is its own trap, and it would
 * mean a controller could be added to a scanned package, appear to work in the API, and vanish here with no
 * indication. A refused startup is loud, is attributable to one commit, and takes thirty seconds to diagnose.
 */
@Component
public class RealtimeSurfaceGuard {

    private static final Logger log = LoggerFactory.getLogger(RealtimeSurfaceGuard.class);

    private final ApplicationContext context;

    public RealtimeSurfaceGuard(ApplicationContext context) {
        this.context = context;
    }

    /**
     * Runs once the context is refreshed, so every bean definition — including anything contributed by
     * auto-configuration — is visible.
     */
    @EventListener(ContextRefreshedEvent.class)
    public void assertNoControllers() {
        Map<String, Object> controllers = context.getBeansWithAnnotation(Controller.class);

        /*
         * Framework-owned controllers are exempt, using the same allow-list the API's two authorization
         * checks use rather than a second opinion about what "framework code" means.
         *
         * The one that actually turns up is Spring Boot's BasicErrorController, which serves /error. It is
         * not an API surface and it must stay: without it a failure during the handshake produces a raw
         * container error page instead of the JSON envelope. Discovered by this guard on its first run,
         * which is the guard working — the alternative would have been shipping an exemption nobody had
         * thought about.
         *
         * getTargetClass, not getClass: a proxied bean reports a CGLIB subclass whose package is the same,
         * but relying on that is the sort of thing that stops being true.
         */
        List<String> offenders = controllers.values().stream()
                .map(org.springframework.aop.support.AopUtils::getTargetClass)
                .filter(type -> !FrameworkOwnedHandlers.isFrameworkOwned(type))
                .map(Class::getName)
                .sorted()
                .toList();

        if (!offenders.isEmpty()) {
            throw new IllegalStateException("""
                    nexora-realtime must serve /ws and nothing else, but %d HTTP controller(s) are \
                    registered: %s.

                    This process depends on nexora-api, so every controller is on the classpath and is kept \
                    out by the component-scan filters in NexoraRealtimeApplication. A controller reaching \
                    this far means it was registered by a scan those filters do not cover — most likely \
                    PlatformConfiguration's own @ComponentScan("com.nexora.platform"), which is unfiltered \
                    because the API needs it that way. Move the class into a module package of its own; do \
                    not relax this check.""".formatted(offenders.size(), offenders));
        }

        log.info("Realtime surface verified: 0 application HTTP controllers registered ({} framework-owned), "
                + "/ws only", controllers.size());
    }
}
