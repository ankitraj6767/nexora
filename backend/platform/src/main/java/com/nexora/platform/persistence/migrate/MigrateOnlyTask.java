package com.nexora.platform.persistence.migrate;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationInfo;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.ImportAutoConfiguration;
import org.springframework.boot.autoconfigure.flyway.FlywayAutoConfiguration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.MapPropertySource;

import java.util.Arrays;
import java.util.Locale;
import java.util.Map;

/**
 * The one-off migrate task ({@code docs/operations/DATABASE_ACCESS.md} §2.5): applies Flyway migrations and exits.
 *
 * <h2>Why</h2>
 * Every JVM service used to run Flyway at startup, so every long-running task held the schema owner's credential in
 * its environment. With {@code NEXORA_FLYWAY_ENABLED=false} the services skip migration and receive only the
 * non-owner application login; this task — started once per deploy, before the services, from the {@code workers}
 * image with {@code --nexora.migrate-only} — is the only process that receives the owner credential, and it lives
 * for as long as the migration takes.
 *
 * <h2>What it boots</h2>
 * Flyway's auto-configuration and nothing else: no web server, no JPA, no Redis, no scheduler, no component scan.
 * The shared {@code application.yml} is read as usual, so {@code spring.flyway.*} (the owner login from
 * {@code NEXORA_DB_MIGRATION_*}, {@code NEXORA_FLYWAY_LOCATIONS}, {@code validate-on-migrate}, {@code clean-disabled})
 * means exactly what it means for the services. {@code spring.flyway.enabled} is forced on at the front of the
 * property sources, so an environment that also sets {@code NEXORA_FLYWAY_ENABLED=false} (the services' value) cannot
 * turn the task into a no-op that reports success.
 *
 * <p>Deliberately <b>not</b> a Spring component: the class carries only {@link ImportAutoConfiguration}, so the
 * platform component scan never picks it up and no other process imports Flyway through it.
 *
 * <h2>Exit status</h2>
 * {@code 0} when the schema is at the latest migration, {@code 1} on any failure (connection, validation, a failed
 * migration). ECS, the Kubernetes Job and {@code depends_on: service_completed_successfully} all key on it.
 */
@ImportAutoConfiguration(FlywayAutoConfiguration.class)
public class MigrateOnlyTask {

    private static final Logger log = LoggerFactory.getLogger(MigrateOnlyTask.class);

    /** The command-line flag. */
    public static final String FLAG = "--nexora.migrate-only";

    /** The environment variable equivalent, for runtimes where adding an argument is awkward. */
    public static final String ENV = "NEXORA_MIGRATE_ONLY";

    MigrateOnlyTask() {
    }

    /** Whether this invocation asked for the migrate task, by flag ({@code --nexora.migrate-only[=true]}) or env. */
    public static boolean requested(String[] args, Map<String, String> env) {
        for (String arg : args == null ? new String[0] : args) {
            if (FLAG.equals(arg) || (FLAG + "=true").equalsIgnoreCase(arg)) {
                return true;
            }
        }
        String value = env == null ? null : env.get(ENV);
        return value != null && "true".equals(value.strip().toLowerCase(Locale.ROOT));
    }

    /** The arguments with the flag removed, so Spring does not bind it as a property. */
    static String[] withoutFlag(String[] args) {
        return Arrays.stream(args == null ? new String[0] : args)
                .filter(arg -> !FLAG.equals(arg) && !arg.toLowerCase(Locale.ROOT).startsWith(FLAG + "="))
                .toArray(String[]::new);
    }

    /**
     * Runs the migration and returns the process exit status. Never calls {@link System#exit}; the caller does.
     */
    public static int run(String[] args) {
        SpringApplication application = new SpringApplication(MigrateOnlyTask.class);
        application.setWebApplicationType(WebApplicationType.NONE);
        application.setBannerMode(Banner.Mode.OFF);
        application.setRegisterShutdownHook(false);
        application.addInitializers(context -> context.getEnvironment().getPropertySources().addFirst(
                new MapPropertySource("nexora-migrate-only", Map.of(
                        "spring.flyway.enabled", "true",
                        "spring.main.lazy-initialization", "false"))));
        try (ConfigurableApplicationContext context = application.run(withoutFlag(args))) {
            // FlywayMigrationInitializer has already migrated during refresh; this reads back where the schema is.
            Flyway flyway = context.getBean(Flyway.class);
            MigrationInfo current = flyway.info().current();
            int pending = flyway.info().pending().length;
            if (pending > 0) {
                log.error("Migrate task finished with {} migration(s) still pending", pending);
                return 1;
            }
            log.info("Migrate task complete: schema at version {} ({})",
                    current == null ? "<empty>" : current.getVersion(),
                    current == null ? "no migrations" : current.getDescription());
            return 0;
        } catch (RuntimeException e) {
            log.error("Migrate task failed", e);
            return 1;
        }
    }
}
