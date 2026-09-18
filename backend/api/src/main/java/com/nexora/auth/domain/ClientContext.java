package com.nexora.auth.domain;

import com.nexora.platform.crypto.Hashing;

/**
 * What we know about the client making an authentication request.
 *
 * <p>Every field here is <b>self-reported and forgeable</b>. None of it is an authorization input. It is
 * used for three legitimate purposes and nothing else: binding a refresh token to a device, telling a
 * user which device a session belongs to, and detecting a login from somewhere new.
 *
 * <p>The raw device id never reaches the database. It is hashed on the way in, so the sessions table
 * holds a correlatable-but-not-reversible value rather than a stable client-supplied identifier.
 *
 * <p>Built from an HTTP request by {@code auth.web.ClientContexts}. That factory deliberately lives in the
 * {@code web} layer rather than here: a domain type that can read a servlet request cannot be constructed by
 * the outbox drain, a scheduled worker or a unit test, and all three reach this domain. {@code MfaChallengeEntity}
 * also reconstructs one from stored columns, which is only possible because this is a plain record.
 *
 * @param platform        {@code android} | {@code ios} | {@code web} | {@code admin}, or null
 * @param appVersion      client version string, or null
 * @param deviceId        raw client device id; hashed before storage
 * @param ipAddress       remote address as resolved by the servlet container behind the proxy
 * @param userAgent       truncated to 500 characters
 * @param approximateCity city-level location only — Nexora collects no precise geolocation
 */
public record ClientContext(
        String platform,
        String appVersion,
        String deviceId,
        String ipAddress,
        String userAgent,
        String approximateCity
) {

    /** {@code sha256(deviceId)}, or null when the client sent no device id. */
    public byte[] deviceIdHash() {
        return deviceId == null || deviceId.isBlank() ? null : Hashing.sha256(deviceId);
    }

    /** True when this device id matches a stored hash. Length-constant. */
    public boolean matchesDevice(byte[] storedHash) {
        if (storedHash == null) {
            // Nothing was bound, so nothing to violate. A client that sent no device id at login
            // cannot be held to one at refresh.
            return true;
        }
        byte[] presented = deviceIdHash();
        return presented != null && Hashing.constantTimeEquals(storedHash, presented);
    }

    /** Never prints the IP, the user agent or the device id. */
    @Override
    public String toString() {
        return "ClientContext[platform=%s, appVersion=%s, hasDeviceId=%s]"
                .formatted(platform, appVersion, deviceId != null);
    }
}
