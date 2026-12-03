package com.nexora;

import com.nexora.platform.PlatformConfiguration;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.AutoConfigurationExcludeFilter;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.persistence.autoconfigure.EntityScan;
import org.springframework.boot.context.TypeExcludeFilter;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.context.annotation.FilterType;
import org.springframework.context.annotation.Import;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.stereotype.Controller;
import org.springframework.transaction.annotation.EnableTransactionManagement;

/**
 * The WebSocket gateway. Serves {@code /ws} and nothing else.
 *
 * <p>Separated from the API because a restart here is <b>user-visible</b>: every connected client
 * reconnects. Tens of thousands of mostly-idle long-lived sockets have a memory profile and a
 * deployment risk that share nothing with a request-serving pod, so an API deploy must not drop them
 * ({@code adr/0009}).
 *
 * <h2>Why this is not {@code @SpringBootApplication}</h2>
 * It is the same three annotations that one is composed of, written out, because the component scan needs
 * two exclusions that {@code @SpringBootApplication} has no attribute for.
 *
 * <p>This module depends on {@code nexora-api}, which it must: frames call the same {@code messaging}
 * services the REST endpoints call, and the only implementations of {@code PrincipalLoader} and
 * {@code SessionRevocationCheck} live there. But {@code nexora-api} also contains around forty
 * {@code @RestController} classes and its own {@code @SpringBootApplication}, and an unqualified scan of
 * {@code com.nexora} would register every one of them — turning "serves {@code /ws} and nothing else" into
 * a second, unmonitored, unrate-limited copy of the entire public API listening on the gateway's port. So:
 *
 * <ul>
 *   <li>{@link Controller} is excluded by annotation, which also covers {@code @RestController} because
 *       that is meta-annotated with it and {@code AnnotationTypeFilter} considers meta-annotations. No
 *       handler method can be mapped, so there is nothing to reach even if a route were guessed.</li>
 *   <li>{@link NexoraApiApplication} is excluded by type. It is a {@code @SpringBootApplication} class in
 *       this very package, so it is squarely in the scan's path: registering it would re-apply its own
 *       unfiltered component scan — undoing the exclusion above — and its {@code @EnableScheduling}, which
 *       would start the outbox drain, the search reconciler and every retention reaper inside the
 *       gateway. {@code NexoraWorkersApplication} needs no exclusion because {@code nexora-workers}
 *       depends on {@code nexora-api} rather than the reverse, so it is not on this classpath.</li>
 * </ul>
 *
 * <p>Scheduling is deliberately <b>not</b> enabled. The gateway's own timers — the 30-second ping and the
 * 60-second token re-check — run on a scheduler it owns, so that turning them on does not also turn on
 * every {@code @Scheduled} method that arrived with {@code nexora-api}. The drain that feeds this
 * process's fan-out runs in {@code nexora-api} and {@code nexora-workers}, where it belongs.
 *
 * <p>{@code scripts/smoke-realtime.sh} asserts the outcome rather than trusting the annotation: it calls
 * a representative API route on the gateway's port and requires a {@code 404}.
 *
 * <h2>Shutdown behaviour</h2>
 * On {@code SIGTERM} this process stops accepting new connections, sends
 * {@code {"t":"ERROR","code":"SERVER_RESTARTING"}} and closes with code {@code 1012}. Clients then
 * reconnect with jittered backoff to a healthy pod. Without the explicit close frame every client
 * would discover the loss by timeout at roughly the same moment and reconnect in a thundering herd.
 * Implemented in {@code com.nexora.realtime.RealtimeMaintenance}.
 *
 * <p>Writes arriving over a frame go through the same {@code messaging} module services the REST
 * endpoints use. There is exactly one write path, which is the point of sharing the codebase rather
 * than extracting a service.
 *
 * <p>The {@code ASSIGNABLE_TYPE} exclusion takes a class literal rather than a name on purpose: renaming or
 * removing {@link NexoraApiApplication} becomes a compile error here instead of a component scan that quietly
 * starts including it again.
 */
@SpringBootConfiguration
@EnableAutoConfiguration
@ComponentScan(
        basePackages = "com.nexora",
        excludeFilters = {
                // The two filters @SpringBootApplication would have applied. Omitting them breaks
                // @TypeExcludeFilter-based slicing and lets auto-configuration classes be scanned as
                // ordinary components.
                @ComponentScan.Filter(type = FilterType.CUSTOM, classes = TypeExcludeFilter.class),
                @ComponentScan.Filter(type = FilterType.CUSTOM, classes = AutoConfigurationExcludeFilter.class),
                // See the class comment. These two are the reason this is not @SpringBootApplication.
                @ComponentScan.Filter(type = FilterType.ANNOTATION, classes = Controller.class),
                @ComponentScan.Filter(type = FilterType.ASSIGNABLE_TYPE,
                        classes = NexoraApiApplication.class)
        })
@Import(PlatformConfiguration.class)
@EnableJpaRepositories(basePackages = "com.nexora")
@EntityScan(basePackages = "com.nexora")
@EnableTransactionManagement
public class NexoraRealtimeApplication {

    public static void main(String[] args) {
        System.setProperty("user.timezone", "UTC");

        SpringApplication application = new SpringApplication(NexoraRealtimeApplication.class);

        /*
         * The port is a default: a deployment may move it, and SERVER_PORT still wins because
         * setDefaultProperties sits at the bottom of the precedence order.
         */
        application.setDefaultProperties(java.util.Map.of("server.port", "8081"));

        /*
         * These three are not defaults. They are overrides, added at the FRONT of the property sources so
         * they beat the shared application.yml — which is the point, because that file says
         * `spring.flyway.enabled: true` outright and a default property loses to it.
         *
         * This module has no application.yml of its own, deliberately. It shares the one inside the
         * nexora-api jar, the same arrangement nexora-workers uses, because two files answering to
         * `classpath:/application.yml` resolve in jar order and that is not something to depend on. So
         * anything specific to this process has to come from somewhere, and the choice is between here and
         * every place the process is launched. Here, because both are correctness rather than convenience:
         *
         *   spring.flyway.enabled  The api owns the schema. Concurrent migration is safe — Flyway takes an
         *                          advisory lock — but it means a gateway restart can block behind a
         *                          migration, and more to the point a gateway that can alter the schema is a
         *                          gateway that can alter the schema. A forgotten environment variable must
         *                          not be what grants that.
         *   springdoc.*            The OpenAPI document is served by springdoc's own controllers, which
         *                          arrive through auto-configuration rather than the component scan — so the
         *                          scan filters below do not exclude them, and the gateway would publish
         *                          /api/v1/openapi.json. RealtimeSurfaceGuard refuses to start in that case,
         *                          correctly; disabling springdoc here is the fix, and adding springdoc to
         *                          the guard's exemptions would have been the mistake.
         *
         * addFirst rather than a command-line argument: two `--spring.flyway.enabled` arguments would be
         * collected into a comma-joined list and fail to bind, so an operator passing the flag explicitly
         * would get a startup failure they could not read.
         */
        application.addInitializers(context -> context.getEnvironment().getPropertySources().addFirst(
                new org.springframework.core.env.MapPropertySource("nexora-realtime-enforced",
                        java.util.Map.of(
                                "spring.flyway.enabled", "false",
                                "springdoc.api-docs.enabled", "false",
                                "springdoc.swagger-ui.enabled", "false"))));

        application.run(args);
    }
}
