package com.nexora.analytics.api;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;

/**
 * One inbound analytics event, as a client sends it.
 *
 * <h2>What is deliberately absent</h2>
 * There is no {@code userId} field and no {@code actorKey} field.
 *
 * <ul>
 *   <li><b>No {@code userId}</b>: the server already knows who is calling, from the session. Accepting one
 *       would create an endpoint where a client asserts whose behaviour it is reporting — which is both an
 *       attribution forgery primitive and a way to write events for an account that never consented.
 *       {@code EVENT_SCHEMA.md} §1 lists {@code userId} in the envelope and says it is "stripped at
 *       ingestion after {@code actorKey} is derived"; not accepting it in the first place is the same
 *       outcome with nothing to strip.</li>
 *   <li><b>No {@code actorKey}</b>: it is derived server-side from the session and the analytics salt. A
 *       client-supplied pseudonym would let anybody write rows attributed to any actor, and the salt is
 *       what makes the pseudonym unlinkable in the first place.</li>
 *   <li><b>No {@code receivedAt}</b>: server clock, set at ingestion. {@code receivedAt - occurredAt} is
 *       the honest offline-lag measure, and it is only honest if one side of the subtraction is ours.</li>
 * </ul>
 *
 * @param eventId       client-generated UUIDv7. The deduplication key: an offline queue that retries must
 *                      not double-count, and only the client can know two deliveries are one event
 * @param name          a registered {@code snake_case} name. An unknown name is rejected, never stored
 * @param schemaVersion per event name, starting at 1
 * @param occurredAt    the client clock, which may be behind. Bounded by {@code EventIngestService}
 * @param anonymousId   device-scoped, rotates on logout and reinstall
 * @param sessionId     new after 30 minutes of inactivity or on cold start
 * @param correlationId joins the event to an API request and its trace
 * @param context       device, locale and consent context. {@code NOT NULL} in the schema
 * @param properties    the event's own fields. Identifiers and enumerations only, enforced by
 *                      {@code PropertyDenyList}
 */
public record EventEnvelope(
        @NotNull UUID eventId,
        @NotBlank @Size(max = AnalyticsEventName.MAX_WIRE_LENGTH) String name,
        @Min(1) int schemaVersion,
        @NotNull Instant occurredAt,
        @Size(max = 64) String anonymousId,
        UUID sessionId,
        @Size(max = 64) String correlationId,
        @NotNull Map<String, Object> context,
        Map<String, Object> properties
) {

    /** Never null, so the deny-list walk and the writer do not each need a null branch. */
    public Map<String, Object> propertiesOrEmpty() {
        return properties == null ? Map.of() : properties;
    }

    public Map<String, Object> contextOrEmpty() {
        return context == null ? Map.of() : context;
    }

    /**
     * The consent the client claims it honoured, from {@code context.consent.analytics}.
     *
     * <p>A <b>hint only</b>, and treated as one. The server re-verifies from its own records and the two
     * must agree; this value can only ever refuse, never permit. Reading it at all is still worth it: a
     * long-open browser tab holds a consent state from whenever it loaded, so a client saying "no" is
     * information the server's own record may not have yet, and honouring it is strictly more protective.
     *
     * @return {@code false} only when the client positively claims no consent; absent or malformed reads
     *         as no claim, which neither grants nor refuses
     */
    public boolean clientClaimsConsentRefused() {
        Object consent = contextOrEmpty().get("consent");
        if (!(consent instanceof Map<?, ?> map)) {
            return false;
        }
        Object analytics = map.get("analytics");
        return Boolean.FALSE.equals(analytics) || "false".equals(analytics);
    }
}
