package com.nexora;

import com.nexora.platform.PlatformConfiguration;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Import;
import org.springframework.data.jpa.repository.config.EnableJpaAuditing;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.transaction.annotation.EnableTransactionManagement;

/**
 * The HTTP API.
 *
 * <p>Hosts every domain module and serves {@code /api/v1}. One of three processes built from this
 * codebase — see {@code docs/architecture/adr/0009-three-deployables.md} for why the split is by
 * workload shape rather than by domain, and why it is not a microservice split.
 *
 * <h2>What happens at startup, and why it can fail</h2>
 * Two checks run on {@code ApplicationReadyEvent} and will refuse to bring the process up:
 *
 * <ul>
 *   <li>{@link com.nexora.platform.security.EndpointAuthorizationCoverage} — every controller method
 *       must declare {@code @PermitAnonymous}, {@code @RequiresPermission} or {@code @RequiresGuard}.
 *       A missing declaration is the most common authorization bug in any system, and a process that
 *       will not boot cannot be worked around the way a skipped test can.</li>
 *   <li>{@link com.nexora.platform.config.StartupSafetyValidator} — in staging and production, refuses
 *       a {@code .env} file on disk, a placeholder secret, an HMAC signing algorithm, or an enabled
 *       bootstrap admin.</li>
 * </ul>
 *
 * <p>If this application fails to start with either message, that is the control working.
 */
/*
 * UserDetailsServiceAutoConfiguration is excluded deliberately.
 *
 * Left on, Spring Boot creates an in-memory user called "user" with a random password printed to the
 * log at every startup. Nexora authenticates with bearer tokens verified by JwtAuthenticationFilter and
 * has no UserDetailsService at all, so that account can authenticate nothing today — but it is a
 * credential that exists, is logged in plaintext, and would become live the moment anyone enabled HTTP
 * Basic or form login for a debugging session. Removing it means there is nothing to enable by accident.
 */
@SpringBootApplication(exclude =
        org.springframework.boot.autoconfigure.security.servlet.UserDetailsServiceAutoConfiguration.class)
@Import(PlatformConfiguration.class)
@EnableJpaRepositories(basePackages = "com.nexora")
@org.springframework.boot.autoconfigure.domain.EntityScan(basePackages = "com.nexora")
@EnableTransactionManagement
@EnableJpaAuditing
@EnableAsync
/*
 * Scheduling drives OutboxDrainWorker. Without it the outbox is an append-only table nobody reads:
 * DomainEventPublisher writes rows correctly, every transaction commits, and no event is ever delivered.
 * That failure is quieter than having no outbox at all, because the writes look like working asynchrony.
 *
 * The drain runs in the API process for now. It belongs in `workers` once that deployable is real, and
 * moving it is a matter of deleting this annotation there and adding it here — the worker claims rows with
 * SKIP_LOCKED, so both running at once is safe rather than a migration hazard.
 */
@org.springframework.scheduling.annotation.EnableScheduling
public class NexoraApiApplication {

    public static void main(String[] args) {
        // UTC everywhere, set before Spring reads any date. A local-zone JVM in a global
        // product produces bugs that only appear in one timezone and only sometimes.
        System.setProperty("user.timezone", "UTC");
        SpringApplication.run(NexoraApiApplication.class, args);
    }
}
