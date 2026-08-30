package com.nexora.platform.observability;

import com.nexora.platform.web.RequestContext;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationHandler;

/**
 * Puts the request's correlation id onto every span, and deliberately nowhere near a metric.
 *
 * <h2>What this buys</h2>
 * The three signals join up. A user quotes the {@code requestId} echoed in their response header; that
 * finds the access log line, and now it also finds the trace — without anybody having to correlate by
 * timestamp, which stops working the moment there is more than one request per millisecond.
 *
 * <h2>Why {@code addHighCardinalityKeyValue} and not {@code addLowCardinalityKeyValue}</h2>
 * This is the whole point of the class. Micrometer sends low-cardinality keys to the metrics backend as
 * tags and high-cardinality keys only to the tracing backend as span attributes. A correlation id is
 * unique per request, so as a metric tag it would create one Prometheus time series per request and
 * exhaust the backend; as a span attribute it costs nothing beyond the span that already exists.
 *
 * <p>The two method names differ by one word and do very different things. Anyone editing this class
 * should treat swapping them as an outage, not a refactor.
 *
 * <h2>Why an ObservationHandler rather than a filter</h2>
 * {@code ObservationFilter} runs before the observation starts, which is before Spring's own
 * instrumentation has established its context. A handler's {@code onStart} runs inside the observation, so
 * the key lands on the span that is actually recorded rather than on a parent that may be discarded by
 * sampling.
 */
public class RequestIdSpanHandler implements ObservationHandler<Observation.Context> {

    /**
     * Span attribute name.
     *
     * <p>{@code nexora.request_id} rather than {@code request_id}: OpenTelemetry reserves the unprefixed
     * namespace for semantic conventions, and a collision there would be silently reinterpreted by a
     * backend that thinks it knows what the key means.
     */
    static final String REQUEST_ID_KEY = "nexora.request_id";

    static final String ROUTE_KEY = "nexora.route";

    @Override
    public void onStart(Observation.Context context) {
        String requestId = RequestContext.requestId();
        // RequestContext.requestId() returns "-" outside a request rather than null, so the sentinel has
        // to be excluded explicitly — otherwise every worker span carries a useless attribute that looks
        // like a real id and joins nothing.
        if (!requestId.isBlank() && !"-".equals(requestId)) {
            // HIGH cardinality. Spans only. See the class javadoc before changing this.
            context.addHighCardinalityKeyValue(io.micrometer.common.KeyValue.of(REQUEST_ID_KEY, requestId));
        }

        // Also high cardinality, because route() carries the concrete URI rather than the template — so it
        // contains ids. The templated route is already a low-cardinality tag on http.server.requests, put
        // there by Spring, which is where a dashboard should read it from.
        RequestContext.route()
                .filter(route -> !route.isBlank())
                .ifPresent(route -> context.addHighCardinalityKeyValue(
                        io.micrometer.common.KeyValue.of(ROUTE_KEY, route)));
    }

    /**
     * Applies to every observation.
     *
     * <p>Not narrowed to HTTP observations on purpose: a worker draining the outbox has a correlation id
     * carried over from the request that wrote the row, and that is precisely the hop that is hardest to
     * follow by hand.
     */
    @Override
    public boolean supportsContext(Observation.Context context) {
        return true;
    }
}
