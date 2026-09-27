package com.nexora.platform.outbound;

import java.util.Map;

/**
 * One push provider (FCM or APNs).
 *
 * <p>Deliberately result-returning rather than throwing: a push send has three outcomes the caller must treat
 * differently — delivered, the token is dead and must be disabled, or a transient failure worth retrying — and an
 * exception hierarchy would make "the token is dead" look like an error when it is ordinary lifecycle.
 */
public interface PushSender {

    /** {@code FCM} or {@code APNS}, matching {@code notifications_device_token.provider}. */
    String provider();

    Result send(String deviceToken, PushMessage message);

    /**
     * What a device shows. {@code data} carries ids only — never content — so a notification delivered after the
     * underlying post went private reveals nothing; the app re-reads through the privacy gate on open.
     *
     * @param collapseKey one notification replaces an earlier one with the same key (a grouped reaction count)
     */
    record PushMessage(String title, String body, Map<String, String> data, String collapseKey, Integer badge) {
        public PushMessage {
            data = data == null ? Map.of() : Map.copyOf(data);
        }

        @Override
        public String toString() {
            return "PushMessage[content withheld]";
        }
    }

    enum Outcome {
        SENT,
        /** The token is unregistered or malformed. Disable it; never retry. */
        INVALID_TOKEN,
        /** Throttled, provider 5xx, network. Retry with backoff. */
        RETRY,
        /** A permanent failure that is not the token's fault (bad credentials, bad payload). */
        FAILED
    }

    record Result(Outcome outcome, String providerRef, String errorCode) {
        public static Result sent(String ref) {
            return new Result(Outcome.SENT, ref, null);
        }

        public static Result of(Outcome outcome, String errorCode) {
            return new Result(outcome, null, errorCode);
        }
    }
}
