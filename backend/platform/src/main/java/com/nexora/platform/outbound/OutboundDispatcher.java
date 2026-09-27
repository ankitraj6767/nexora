package com.nexora.platform.outbound;

import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.time.Duration;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.Function;

/**
 * Sends one-time-code messages (mail, SMS) off the request thread, with bounded retries.
 *
 * <h2>Why asynchronous</h2>
 * Two reasons, and the second is the one that matters. A slow provider would otherwise hold a registration or
 * reset request open for its whole round trip. And the anti-enumeration controls on those endpoints equalise
 * timing between "account exists" and "account does not" — a synchronous send whose latency depends on which
 * message was chosen would reintroduce exactly the timing difference they remove.
 *
 * <h2>Why in memory rather than through the outbox</h2>
 * These messages carry one-time codes and reset links. Persisting them in {@code platform_outbox_event} would put
 * live credentials in a table that is retained, replicated and backed up. The cost is stated plainly: a process
 * that dies with messages queued loses them, and the user asks for another code — every flow here has a resend.
 *
 * <p>Retries are for transient failures (a 4xx SMTP reply, a throttled API). After the last attempt the failure is
 * counted and logged without the recipient or the content.
 *
 * @param <T> the message type
 */
final class OutboundDispatcher<T> implements AutoCloseable {

    private static final Logger log = LoggerFactory.getLogger(OutboundDispatcher.class);

    private static final int ATTEMPTS = 3;
    private static final Duration FIRST_BACKOFF = Duration.ofSeconds(2);

    private final ThreadPoolExecutor executor;
    private final MeterRegistry meters;
    private final String channel;
    private final String provider;
    private final Function<T, String> describe;

    /**
     * @param channel  {@code mail} or {@code sms}; names the metric ({@code nexora_<channel>_total}) and the threads
     * @param describe what may be logged about a message on failure. Never the recipient or the content
     */
    OutboundDispatcher(String channel, String provider, MeterRegistry meters, Function<T, String> describe) {
        this.channel = channel;
        this.provider = provider;
        this.meters = meters;
        this.describe = describe;
        this.executor = new ThreadPoolExecutor(2, 4, 60, TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(1_000),
                runnable -> {
                    Thread thread = new Thread(runnable, "nexora-" + channel + "-" + provider);
                    thread.setDaemon(true);
                    return thread;
                });
    }

    /** @throws RejectedExecutionException when the queue is full — the provider is down, not slow */
    void submit(T message, Consumer<T> transport) {
        try {
            executor.execute(() -> deliver(message, transport));
        } catch (RejectedExecutionException e) {
            // A thousand messages queued means the provider is down. Refusing here surfaces that to the caller
            // rather than growing memory without bound.
            count("rejected");
            throw e;
        }
    }

    private void deliver(T message, Consumer<T> transport) {
        Duration backoff = FIRST_BACKOFF;
        for (int attempt = 1; attempt <= ATTEMPTS; attempt++) {
            try {
                transport.accept(message);
                count("sent");
                return;
            } catch (RuntimeException e) {
                if (attempt == ATTEMPTS || e instanceof PermanentFailure) {
                    count("failed");
                    log.warn("{} {} via {} failed after {} attempt(s): {}", channel, describe.apply(message),
                            provider, attempt, e.getMessage() == null ? e.getClass().getSimpleName()
                                    : e.getClass().getSimpleName() + " " + e.getMessage());
                    return;
                }
                count("retried");
                try {
                    Thread.sleep(backoff.toMillis());
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    return;
                }
                backoff = backoff.multipliedBy(2);
            }
        }
    }

    private void count(String outcome) {
        if (meters != null) {
            meters.counter("nexora_" + channel + "_total", "provider", provider, "outcome", outcome).increment();
        }
    }

    @Override
    public void close() {
        executor.shutdown();
        try {
            executor.awaitTermination(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /**
     * A failure retrying cannot fix: a number the provider says is invalid, an account that is not permitted to send
     * there. Retrying these costs money (SMS is billed per attempt at some providers) and changes nothing.
     */
    static final class PermanentFailure extends RuntimeException {
        PermanentFailure(String message) {
            super(message);
        }
    }
}
