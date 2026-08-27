package com.nexora.auth.domain;

import com.nexora.platform.crypto.Hashing;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpHeaders;

import java.util.Locale;
import java.util.Set;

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

    private static final Set<String> KNOWN_PLATFORMS = Set.of("android", "ios", "web", "admin");
    private static final int USER_AGENT_MAX = 500;

    /**
     * Builds the context from request headers.
     *
     * <p>An unrecognised platform becomes null rather than being stored verbatim, because the column has
     * a check constraint and a forged header must not be able to cause a 500.
     */
    public static ClientContext from(HttpServletRequest request) {
        String platform = normalisePlatform(
                request.getHeader(com.nexora.platform.web.RequestContext.HEADER_PLATFORM));
        String appVersion = truncate(
                request.getHeader(com.nexora.platform.web.RequestContext.HEADER_APP_VERSION), 20);
        String deviceId = truncate(
                request.getHeader(com.nexora.platform.web.RequestContext.HEADER_DEVICE_ID), 200);
        String userAgent = truncate(request.getHeader(HttpHeaders.USER_AGENT), USER_AGENT_MAX);

        return new ClientContext(
                platform,
                appVersion,
                deviceId,
                request.getRemoteAddr(),
                userAgent,
                // Resolved from a GeoIP database when one is configured. None is, so this stays null
                // rather than being guessed - a wrong city on a security screen is worse than none.
                null);
    }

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

    private static String normalisePlatform(String raw) {
        if (raw == null) {
            return null;
        }
        String lower = raw.strip().toLowerCase(Locale.ROOT);
        return KNOWN_PLATFORMS.contains(lower) ? lower : null;
    }

    private static String truncate(String value, int max) {
        if (value == null) {
            return null;
        }
        String stripped = value.strip();
        if (stripped.isEmpty()) {
            return null;
        }
        return stripped.length() <= max ? stripped : stripped.substring(0, max);
    }

    /** Never prints the IP, the user agent or the device id. */
    @Override
    public String toString() {
        return "ClientContext[platform=%s, appVersion=%s, hasDeviceId=%s]"
                .formatted(platform, appVersion, deviceId != null);
    }
}
