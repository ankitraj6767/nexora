package com.nexora.analytics.api;

import java.util.List;
import java.util.Map;

/**
 * What happened to a batch.
 *
 * <h2>Why a batch never fails</h2>
 * The response is {@code 202 Accepted} whatever the outcome of individual events, and the endpoint returns
 * a per-reason tally rather than an error. Three reasons, in order of how much they matter:
 *
 * <ol>
 *   <li><b>Analytics must never degrade the product.</b> A {@code 4xx} on telemetry makes a client retry,
 *       and a client that retries a batch the server will always reject retries forever — spending a
 *       user's battery and data plan on our instrumentation bug.</li>
 *   <li><b>A batch is heterogeneous.</b> Fifty events, of which one is consent-gated for an account that
 *       withdrew consent. Rejecting the batch would discard forty-nine acceptable events; accepting it
 *       wholesale would store one that must not be stored. Per-event outcomes are the only correct
 *       answer.</li>
 *   <li><b>A drop is frequently correct behaviour.</b> "Consent not granted" is the system working. If
 *       that were an error, the error rate of a healthy deployment in an opt-in region would be near
 *       100%, and nobody would be able to use it to find real faults.</li>
 * </ol>
 *
 * <p>What makes this safe rather than a way to hide bugs is that {@code dropped} is broken down by reason
 * and every reason is also a counter. A client team can see its own rejected events, and an operator can
 * see the aggregate, without either having to infer it from an HTTP status.
 *
 * @param accepted   events written
 * @param duplicates events already present, identified by {@code eventId}. Not a fault: it means an
 *                   offline retry worked exactly as designed
 * @param dropped    count per reason
 * @param rejected   per-event diagnostics for the malformed ones, capped. Carries the event id and a
 *                   reason, never a property value
 */
public record IngestResult(
        int accepted,
        int duplicates,
        Map<String, Integer> dropped,
        List<Rejection> rejected
) {

    /**
     * How many per-event diagnostics come back.
     *
     * <p>Twenty. Enough for a developer to see the pattern in a bad batch; bounded so a client sending
     * fifty malformed events does not receive a response larger than its request, and so this cannot be
     * used to amplify traffic.
     */
    public static final int MAX_REJECTIONS_REPORTED = 20;

    /**
     * @param eventId the client's own id, so it can find the event in its queue
     * @param reason  a stable machine reason
     * @param detail  where the problem is. For a deny-list hit this is a property <em>path</em> and never
     *                a value — reporting the value back would echo the personal data we just refused
     */
    public record Rejection(String eventId, String reason, String detail) {
    }

    public int total() {
        return accepted + duplicates + dropped.values().stream().mapToInt(Integer::intValue).sum();
    }
}
