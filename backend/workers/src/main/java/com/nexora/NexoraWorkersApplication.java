package com.nexora;

import com.nexora.platform.PlatformConfiguration;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.AutoConfigurationExcludeFilter;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.context.TypeExcludeFilter;
import org.springframework.boot.persistence.autoconfigure.EntityScan;
import org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.context.annotation.FilterType;
import org.springframework.context.annotation.Import;
import org.springframework.data.jpa.repository.config.EnableJpaAuditing;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.transaction.annotation.EnableTransactionManagement;

/**
 * Background work: outbox drain, feed fan-out, media pipeline, notification dispatch, link unfurl,
 * export and deletion sagas, retention reapers, partition provisioning.
 *
 * <p>Serves no HTTP traffic except {@code /actuator/health} and {@code /actuator/prometheus}.
 *
 * <p>Separated from the API because an ffmpeg transcode wants 2 vCPU and 1 GiB for two minutes and
 * must never compete with a request thread — a media burst would otherwise show up as feed p99
 * latency. It also lets workers run on spot capacity and scale to zero overnight
 * ({@code adr/0009}).
 *
 * <h2>Every job is idempotent</h2>
 * A worker may be killed mid-job at any moment (deploy, spot reclaim, OOM on a pathological file).
 * Jobs therefore record {@code (consumer, eventId)} in {@code platform_consumed_event} in the same
 * transaction as their side effect, so a retry is a no-op rather than a double-send. This is what
 * makes at-least-once delivery safe ({@code adr/0008}).
 *
 * <p>Jobs also treat an event payload as a <b>pointer, not truth</b>: they reload the aggregate by id
 * and re-evaluate authorization before acting. A replayed or delayed event therefore cannot act on
 * state that has since changed — a post deleted between publish and consume is not fanned out.
 */
@SpringBootConfiguration
@EnableAutoConfiguration(exclude = UserDetailsServiceAutoConfiguration.class)
@ComponentScan(basePackages = "com.nexora", excludeFilters = {
        @ComponentScan.Filter(type = FilterType.CUSTOM, classes = TypeExcludeFilter.class),
        @ComponentScan.Filter(type = FilterType.CUSTOM, classes = AutoConfigurationExcludeFilter.class),
        // The API module supplies worker services, not a second application root or repository registrar.
        @ComponentScan.Filter(type = FilterType.ASSIGNABLE_TYPE, classes = NexoraApiApplication.class)
})
@Import(PlatformConfiguration.class)
@EnableJpaRepositories(basePackages = "com.nexora")
@EntityScan(basePackages = "com.nexora")
@EnableTransactionManagement
// Preserve these shared facilities without discovering NexoraApiApplication.
@EnableJpaAuditing
@EnableAsync
@EnableScheduling
public class NexoraWorkersApplication {

    /**
     * Starts the workers — or, with {@code --nexora.migrate-only} (or {@code NEXORA_MIGRATE_ONLY=true}), runs the
     * one-off Flyway migrate task and exits with its status instead ({@code DATABASE_ACCESS.md} §2.5). The same image
     * serves both so the migrations a deploy applies are the ones built into the release it deploys.
     */
    public static void main(String[] args) {
        System.setProperty("user.timezone", "UTC");
        if (com.nexora.platform.persistence.migrate.MigrateOnlyTask.requested(args, System.getenv())) {
            System.exit(com.nexora.platform.persistence.migrate.MigrateOnlyTask.run(args));
        }
        SpringApplication.run(NexoraWorkersApplication.class, args);
    }
}
