package com.nexora.analytics.domain;

import com.nexora.analytics.api.AnalyticsEventName;
import com.nexora.analytics.api.EventEnvelope;
import com.nexora.analytics.api.IngestResult;
import com.nexora.analytics.infrastructure.AnalyticsEventStore;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.web.RequestContext;
import com.nexora.privacy.api.ConsentPurpose;
import com.nexora.privacy.api.TelemetryConsent;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Accepts a batch of analytics events, or declines to.
 *
 * <h2>This is the class two documents named as the enforcement point</h2>
 * {@code PRIVACY_MODEL.md} rows 28 and 29 both name {@code EventIngestService#accept} as where the
 * telemetry and personalisation settings are honoured, {@code EVENT_SCHEMA.md} §4 draws a diagram of it
 * re-verifying consent, and §1.1 says its property deny-list is enforced by a test. None of it existed.
 * The client package was the honest one: {@code packages/analytics-events} says in its own header that no
 * ingestion endpoint exists and ships a transport that drops events on the floor.
 *
 * <h2>The client's consent flag can only refuse, never permit</h2>
 * This is the single most important line in the module. {@code context.consent.analytics} arrives from the
 * caller, so treating it as permission would mean anybody could collect gated telemetry for any account by
 * setting a boolean. It is still read, because it is strictly more protective than ignoring it: a
 * long-open browser tab holds whatever consent state it loaded with, so a client saying "no" is sometimes
 * fresher than our own record. So the rule is an AND — the server's verdict and the client's claim must
 * both permit — which is what {@code EVENT_SCHEMA.md} means by "a mismatch DROPS it".
 *
 * <h2>Consent is resolved once per batch, not once per event</h2>
 * One request has one caller. Resolving per event would be fifty identical reads of three tables, and the
 * obvious fix — caching the verdict — would then need an invalidation story for consent withdrawal, which
 * is the last thing that should be eventually consistent. Once per request is both faster and simpler to
 * reason about.
 *
 * <h2>Nothing here throws for a rejected event</h2>
 * A drop is a tallied outcome, not an exception. See {@link IngestResult} for why the endpoint returns
 * {@code 202} even when every event in the batch is refused.
 */
@Service
public class EventIngestService {

    private static final Logger log = LoggerFactory.getLogger(EventIngestService.class);

    /**
     * How far in the past an {@code occurredAt} may be.
     *
     * <p>48 hours. The client caps its offline queue at 24 hours ({@code EVENT_SCHEMA.md} §5), so this is
     * twice the queue's own bound — enough for a device that was off, a clock that is behind, and a slow
     * drain, without accepting events from an arbitrary past.
     *
     * <p>This constant is paired with {@link DailyMetricsWorker#RECOMPUTE_DAYS} and the relationship is
     * load-bearing: the rollup recomputes a trailing window, and if an event could be accepted from
     * further back than that window, it would land in a day whose totals had already been finalised and
     * would never be counted. {@code EventIngestServiceTest} asserts the inequality so the two cannot
     * drift apart.
     */
    public static final Duration MAX_BACKDATE = Duration.ofHours(48);

    /**
     * How far in the future an {@code occurredAt} may be.
     *
     * <p>One hour, for clock skew. A device with a badly wrong clock is common; accepting a week into the
     * future would put rows in a partition ahead of the current month and make them visible to a rollup
     * that runs before the day they claim to be from.
     */
    public static final Duration MAX_CLOCK_SKEW = Duration.ofHours(1);

    private final AnalyticsEventStore store;
    private final TelemetryConsent consent;
    private final PropertyDenyList denyList;
    private final ActorKeyDeriver actorKeys;
    private final ActorKeyLinker actorKeyLinker;
    private final RateLimiter rateLimiter;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public EventIngestService(AnalyticsEventStore store,
                              TelemetryConsent consent,
                              PropertyDenyList denyList,
                              ActorKeyDeriver actorKeys,
                              ActorKeyLinker actorKeyLinker,
                              RateLimiter rateLimiter,
                              Clock clock,
                              ObjectProvider<MeterRegistry> meters) {
        this.store = store;
        this.consent = consent;
        this.denyList = denyList;
        this.actorKeys = actorKeys;
        this.actorKeyLinker = actorKeyLinker;
        this.rateLimiter = rateLimiter;
        this.clock = clock;
        this.meters = meters;
    }

    /**
     * Validates, gates and stores a batch.
     *
     * @throws com.nexora.platform.error.NexoraException {@code RATE_LIMITED} — the one thing that does
     *         throw, because it is about the caller's behaviour rather than about an event
     */
    public IngestResult accept(NexoraPrincipal principal, List<EventEnvelope> events) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.ANALYTICS_INGEST, rateLimitKeyFor(principal));

        Instant now = clock.instant();
        UUID actorId = principal == null || principal.isAnonymous() ? null : principal.userId();

        // One consent read for the whole batch. See the class javadoc.
        TelemetryConsent.Verdict verdict = consent.verify(actorId, ConsentPurpose.ANALYTICS);

        // Restricted processing removes the account from analytics entirely, including the
        // strictly-necessary bucket. Necessary means "the service cannot run safely without it", and
        // product analytics is not that — the security and audit records that genuinely are necessary
        // live in other tables with their own lawful basis.
        boolean restricted =
                verdict.reason() == TelemetryConsent.Reason.DENIED_RESTRICTED_PROCESSING;

        // From the principal, which derives the band from the birth date at load time. Consent alone treats a
        // consenting 13-17 account like an adult for the consent-gated bucket; the per-event flag is what narrows it.
        boolean minor13To17 = actorId != null
                && principal.ageBand() == NexoraPrincipal.AgeBand.MINOR_13_17;

        Map<String, Integer> dropped = new LinkedHashMap<>();
        List<IngestResult.Rejection> rejections = new ArrayList<>();
        List<AnalyticsEventStore.Row> rows = new ArrayList<>(events.size());

        // Keyed under the active salt version, which the row records. The anonymous case still records the active
        // version so the column is never a lie about what would have keyed it.
        ActorKeyDeriver.ActorKey derived = actorId == null ? null : actorKeys.derive(actorId);
        byte[] actorKey = derived == null ? null : derived.key();
        int saltVersion = derived == null ? actorKeys.activeVersion() : derived.version();

        for (EventEnvelope envelope : events) {
            Optional<AnalyticsEventName> resolved =
                    AnalyticsEventName.fromWireName(envelope.name());
            if (resolved.isEmpty()) {
                // An unregistered name is refused rather than stored, so the schema cannot drift
                // silently. Reported per event because this is always a client bug and the client team
                // needs to know which name.
                reject(dropped, rejections, envelope, "unregistered_event",
                        "not in the event registry");
                continue;
            }
            AnalyticsEventName name = resolved.get();

            Optional<String> outOfRange = checkOccurredAt(envelope.occurredAt(), now);
            if (outOfRange.isPresent()) {
                reject(dropped, rejections, envelope, "occurred_at_out_of_range", outOfRange.get());
                continue;
            }

            Optional<String> violation =
                    denyList.firstViolation(envelope.contextOrEmpty(), envelope.propertiesOrEmpty());
            if (violation.isPresent()) {
                // The detail is a property path and a shape description, never a value. See
                // PropertyDenyList.
                reject(dropped, rejections, envelope, "property_denied", violation.get());
                log.warn("Analytics event '{}' refused: {}", name.wireName(), violation.get());
                continue;
            }

            if (restricted) {
                count(dropped, "restricted_processing");
                continue;
            }

            if (minor13To17 && !name.collectableFromMinor13To17()) {
                // A hard limit, checked before consent the way ConsentRule checks its hard limits first: a
                // MINOR_13_17 account contributes N plus the declared subset only (EVENT_SCHEMA.md §4), and consent
                // does not widen that. Distinct from the consent tallies so the drop is attributable.
                count(dropped, "minor_ineligible");
                continue;
            }

            if (name.requiresConsent()) {
                if (!verdict.permitted()) {
                    // Tagged with the verdict's own reason, so the tally distinguishes "nobody has been
                    // asked yet" from "this user declined". Those need opposite responses.
                    count(dropped, "consent_" + verdict.reason().tag());
                    continue;
                }
                if (envelope.clientClaimsConsentRefused()) {
                    count(dropped, "client_claimed_refusal");
                    continue;
                }
            }

            rows.add(new AnalyticsEventStore.Row(
                    envelope.eventId(),
                    name.wireName(),
                    envelope.schemaVersion(),
                    envelope.occurredAt(),
                    now,
                    actorKey,
                    saltVersion,
                    envelope.anonymousId(),
                    envelope.sessionId(),
                    // Falls back to this request's id when the client did not supply one, so an event can
                    // always be joined to the request that carried it.
                    envelope.correlationId() == null
                            ? RequestContext.requestId()
                            : envelope.correlationId(),
                    envelope.contextOrEmpty(),
                    envelope.propertiesOrEmpty().isEmpty() ? null : envelope.propertiesOrEmpty()));
        }

        if (!rows.isEmpty() && actorId != null) {
            // During a salt transition window, link this account's older keys to the active one before any
            // active-version row lands, so no rollup ever sees the person under two keys. A no-op otherwise.
            actorKeyLinker.ensureLinked(actorId);
        }
        int inserted = rows.isEmpty() ? 0 : store.append(rows);
        int duplicates = rows.size() - inserted;

        record(inserted, duplicates, dropped);

        return new IngestResult(inserted, duplicates, Map.copyOf(dropped), List.copyOf(rejections));
    }

    /**
     * Whether an event's client timestamp is acceptable.
     *
     * @return the reason it is not, or empty
     */
    private Optional<String> checkOccurredAt(Instant occurredAt, Instant now) {
        if (occurredAt.isBefore(now.minus(MAX_BACKDATE))) {
            return Optional.of("older than " + MAX_BACKDATE.toHours() + "h");
        }
        if (occurredAt.isAfter(now.plus(MAX_CLOCK_SKEW))) {
            return Optional.of("more than " + MAX_CLOCK_SKEW.toMinutes() + "min in the future");
        }
        return Optional.empty();
    }

    /**
     * The bucket key for this caller.
     *
     * <p>Per account when there is one. For an anonymous caller — and there legitimately are some, because
     * {@code registration_started} and {@code login_failed} fire before a session exists — the device
     * header is the only identifier available.
     *
     * <p>Worth stating plainly: {@code X-Nexora-Device-Id} is client-supplied and rotating it defeats this
     * bucket. That is not fixable here. The controls that actually bound anonymous ingestion volume are
     * the WAF rate rule and the ALB in front of the service, which is where per-IP limiting belongs; this
     * limiter exists to stop one authenticated account from monopolising the write path.
     */
    private static String rateLimitKeyFor(NexoraPrincipal principal) {
        if (principal == null || principal.isAnonymous()) {
            return RateLimiter.deviceKey(RequestContext.deviceId().orElse(null));
        }
        return RateLimiter.userKey(principal.userId(), principal.trustLevel());
    }

    private void reject(Map<String, Integer> dropped,
                        List<IngestResult.Rejection> rejections,
                        EventEnvelope envelope,
                        String reason,
                        String detail) {
        count(dropped, reason);
        if (rejections.size() < IngestResult.MAX_REJECTIONS_REPORTED) {
            rejections.add(new IngestResult.Rejection(
                    envelope.eventId() == null ? null : envelope.eventId().toString(),
                    reason,
                    detail));
        }
    }

    private static void count(Map<String, Integer> dropped, String reason) {
        dropped.merge(reason, 1, Integer::sum);
    }

    private void record(int accepted, int duplicates, Map<String, Integer> dropped) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry == null) {
            return;
        }
        if (accepted > 0) {
            registry.counter("nexora_analytics_events_accepted_total").increment(accepted);
        }
        if (duplicates > 0) {
            registry.counter("nexora_analytics_events_duplicate_total").increment(duplicates);
        }
        dropped.forEach((reason, amount) ->
                // The reason is a bounded set: the structural rejections plus one per consent verdict
                // reason. Bounded matters — ObservabilityConfiguration caps series and strips
                // identifier-shaped tags, and an unbounded reason here would be exactly the sort of
                // label that trips it.
                registry.counter("nexora_analytics_events_dropped_total", "reason", reason)
                        .increment(amount));
    }
}
