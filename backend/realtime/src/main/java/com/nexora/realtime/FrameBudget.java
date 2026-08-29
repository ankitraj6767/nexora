package com.nexora.realtime;

import java.time.Clock;

/**
 * The per-connection inbound frame limit: twenty frames a second
 * ({@code SYSTEM_ARCHITECTURE.md} §3).
 *
 * <h2>Why this is not the Redis rate limiter</h2>
 * {@link com.nexora.platform.ratelimit.RateLimiter} is the right tool for every limit in the HTTP layer,
 * because those limits are per-account or per-IP and requests for one account land on any pod. This limit is
 * per <em>connection</em>, and a connection lives on exactly one pod for its whole life. A distributed
 * counter would therefore buy nothing — there is no second party to coordinate with — and would cost a Redis
 * round trip on every frame, which at the limit is twenty round trips per second per connection. A gateway
 * holding ten thousand sockets would generate more Redis traffic enforcing the limit than the application
 * generates doing work.
 *
 * <p>The account-level limits that <em>do</em> need coordinating are still enforced by the shared limiter,
 * because they live inside the services a frame calls: {@code MessageService.send} consumes
 * {@code MESSAGE_SEND} exactly as it does for a REST send. So a client cannot use the gateway to escape a
 * limit; this only bounds how fast one socket may talk before the pod stops listening.
 *
 * <h2>A fixed window, not a token bucket</h2>
 * Two fields and no allocation, against a bucket's refill arithmetic. The known imprecision is that a client
 * can send the whole allowance at the end of one window and again at the start of the next — momentarily
 * double the rate. That is harmless for a limit whose purpose is bounding sustained load rather than
 * smoothing bursts, and burstiness is exactly what a chat client legitimately does when somebody pastes
 * three messages at once.
 *
 * <p>Not thread-safe, and it does not need to be: Spring's WebSocket support delivers messages for one
 * session in order on one thread at a time, and this instance belongs to one session.
 */
final class FrameBudget {

    private final Clock clock;
    private final int limit;
    private final long windowMillis = 1_000;

    private long windowStart;
    private int used;

    FrameBudget(Clock clock, int framesPerSecond) {
        this.clock = clock;
        this.limit = framesPerSecond;
        this.windowStart = clock.millis();
    }

    /**
     * Charges one frame.
     *
     * @return false when the connection has exceeded its allowance and should be closed with {@code 4429}
     */
    boolean tryConsume() {
        long now = clock.millis();
        if (now - windowStart >= windowMillis) {
            windowStart = now;
            used = 0;
        }
        if (used >= limit) {
            return false;
        }
        used++;
        return true;
    }
}
