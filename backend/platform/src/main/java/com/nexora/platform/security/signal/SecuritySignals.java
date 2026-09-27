package com.nexora.platform.security.signal;

import java.util.Map;
import java.util.UUID;

/**
 * The sink every module reports anti-abuse signals to.
 *
 * <p>Implemented by the {@code security} module ({@code SecuritySignalService}). Producers inject it as an
 * {@code ObjectProvider} and call {@link #record} fire-and-forget, so a deployment without the module — or a sink
 * that is failing — can never fail the write that produced the signal. That is a hard requirement rather than a
 * preference: a signal is evidence about a request, and evidence collection that can refuse the request it is
 * observing becomes a denial-of-service lever for whoever can make the sink slow.
 *
 * <h2>What may go in a signal</h2>
 * Identifiers and small facts only, for the same reason event payloads are held to them by
 * {@code EventPayloadPiiTest}: a signal row outlives the request, is readable by security staff, and survives
 * account deletion pseudonymously. So:
 * <ul>
 *   <li>{@code subjectUserId} is an account id, never a handle or address.</li>
 *   <li>{@code subjectKey} is for subjects that are not accounts (an IP, a device, a login identifier). The
 *       implementation <b>hashes</b> it before storage; callers pass the raw value so the hash is computed in one
 *       place with one pepper.</li>
 *   <li>{@code detail} values are short labels and counts — a policy name, a domain, a number of recipients. Never a
 *       body, a URL path, an address or an IP.</li>
 * </ul>
 *
 * <h2>Aggregation</h2>
 * {@code dedupeKey}, when present, makes the write an upsert: a second signal with the same key increments
 * {@code occurrences} and moves {@code last_seen_at} rather than inserting. Producers that can fire at request rate —
 * the rate limiter above all — must supply one that includes a time bucket, which is what bounds the table.
 */
public interface SecuritySignals {

    /** Records a signal. Must never throw and must never block the caller on I/O. */
    void record(Signal signal);

    /**
     * One observation.
     *
     * @param type          what was observed
     * @param subjectUserId the account the signal is about, or null when the subject is not an account
     * @param subjectKey    a non-account subject (raw IP, device id, identifier). Hashed before storage. Null when
     *                      {@code subjectUserId} identifies the subject
     * @param score         0..1, how strongly this single observation indicates abuse. Clamped by the sink
     * @param detector      the component that produced it, for triage ("rate-limiter", "post-simhash")
     * @param detail        short, PII-free facts. Copied and truncated by the sink
     * @param dedupeKey     aggregation key, or null for one row per observation
     */
    record Signal(SignalType type,
                  UUID subjectUserId,
                  String subjectKey,
                  double score,
                  String detector,
                  Map<String, String> detail,
                  String dedupeKey) {

        public Signal {
            if (type == null) {
                throw new IllegalArgumentException("A signal needs a type");
            }
            detail = detail == null ? Map.of() : Map.copyOf(detail);
            score = Double.isNaN(score) ? 0 : Math.clamp(score, 0.0, 1.0);
        }

        /** An account-scoped signal. */
        public static Signal about(SignalType type, UUID userId, double score, String detector,
                                   Map<String, String> detail, String dedupeKey) {
            return new Signal(type, userId, null, score, detector, detail, dedupeKey);
        }
    }
}
