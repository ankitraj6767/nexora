package com.nexora.platform.scheduling;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/**
 * The scheduler every {@code @Scheduled} worker runs on.
 *
 * <h2>Why not Spring Boot's default</h2>
 * With virtual threads enabled, Boot 3.4 supplies a {@code SimpleAsyncTaskScheduler}, which runs every
 * fixed-delay task on its single scheduler thread. So the workers queued behind one another: a search
 * reconciliation traversal (tens of seconds on a real index) held up the notification delivery worker and
 * the outbox drain for as long as it ran, and a security alert or a push waited on an unrelated batch job.
 *
 * <p>A small platform-thread pool instead. Each worker still never overlaps itself (fixed delay counts from
 * the end of the previous run), but a slow one no longer blocks the rest. Workers with genuinely long or
 * blocking work (video transcoding) keep their own executors on top of this.
 *
 * <p>Declared as {@code taskScheduler}, which is the bean {@code @EnableScheduling} resolves and whose
 * presence makes Boot's own auto-configured scheduler back off.
 */
@Configuration
public class SchedulingConfiguration {

    private static final Logger log = LoggerFactory.getLogger(SchedulingConfiguration.class);

    @Bean(name = "taskScheduler")
    public ThreadPoolTaskScheduler taskScheduler(
            @Value("${nexora.scheduling.pool-size:4}") int poolSize) {
        ThreadPoolTaskScheduler scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(Math.max(2, poolSize));
        scheduler.setThreadNamePrefix("scheduling-");
        // A throwing worker is logged and rescheduled rather than silently cancelled.
        scheduler.setErrorHandler(error -> log.error("Scheduled task failed", error));
        scheduler.setAwaitTerminationSeconds(10);
        scheduler.setWaitForTasksToCompleteOnShutdown(true);
        return scheduler;
    }
}
