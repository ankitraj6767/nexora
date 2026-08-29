package com.nexora.platform.realtime;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

/**
 * The Redis pub/sub implementation of {@link RealtimeBus}.
 *
 * <p>One {@code PUBLISH} per notice, JSON-encoded. No batching: a notice is small, publishes are cheap, and
 * batching would add latency to the one thing on this path a person can perceive.
 *
 * <h2>Failures are counted, not raised</h2>
 * A publish happens on the tail of a write that has already committed. Throwing here would turn a Redis blip
 * into a failed message send — the message is in PostgreSQL either way, so the only thing a caller could do
 * with the exception is report a false failure to somebody whose message actually sent. So the failure is
 * swallowed, logged at debug and counted, and the metric is how an operator sees it. The visible symptom is
 * a message that appears on the recipient's next refresh instead of instantly, which is exactly the
 * degradation {@link RealtimeBus} documents.
 */
@Component
public class RedisRealtimeBus implements RealtimeBus {

    private static final Logger log = LoggerFactory.getLogger(RedisRealtimeBus.class);

    private final StringRedisTemplate redis;
    private final ObjectMapper json;
    private final Counter published;
    private final Counter failed;

    public RedisRealtimeBus(StringRedisTemplate redis, ObjectMapper json, MeterRegistry meters) {
        this.redis = redis;
        this.json = json;
        this.published = Counter.builder("nexora.realtime.notice.published")
                .description("Realtime notices published to the bus")
                .register(meters);
        this.failed = Counter.builder("nexora.realtime.notice.failed")
                .description("Realtime notices that could not be published; subscribers see a delay")
                .register(meters);
    }

    @Override
    public void publish(RealtimeNotice notice) {
        if (notice == null || notice.channel() == null) {
            return;
        }
        try {
            redis.convertAndSend(RealtimeBus.topic(notice.channel()), json.writeValueAsString(notice));
            published.increment();
        } catch (Exception e) {
            // Deliberately catching Exception, not RuntimeException: Jackson's writeValueAsString throws a
            // checked JsonProcessingException, and a serialisation bug must degrade the same way an outage
            // does rather than escaping into a caller that has already committed.
            failed.increment();
            log.debug("Realtime notice dropped for channel {}: {}", notice.channel(), e.toString());
        }
    }
}
