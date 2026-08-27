package com.nexora.platform.pagination;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Optional;
import java.util.UUID;

/**
 * Encodes and decodes cursors as HMAC-signed, opaque base64url strings.
 *
 * <h2>Why a cursor is signed at all</h2>
 * An unsigned keyset cursor is functionally fine — it is just {@code (timestamp, id)} — and that is
 * what most systems ship. The problem is that it is also perfectly transferable: a scraper can farm
 * cursors with one account and replay them from a pool of others, or feed a hand-crafted cursor to
 * walk a list it was never served. Binding the cursor to the principal, the endpoint and the filter
 * set costs one HMAC per page and closes that off ({@code THREAT_MODEL.md} T-15).
 *
 * <h2>Wire format</h2>
 * <pre>
 *   base64url( HMAC-SHA256(key, payload)[0..16) || payload )
 *   payload = "1|sortKey|lastId|principalId|endpointId|filterHash|issuedAtMillis"
 * </pre>
 * A 16-byte truncated MAC is used rather than the full 32: it is far beyond what is needed to resist
 * forgery for a value with a one-hour lifetime, and it keeps the cursor short enough to sit
 * comfortably in a URL.
 *
 * <h2>Key rotation</h2>
 * Two keys are accepted on decode and only the current key is used to sign, so a rotation does not
 * break cursors already in flight. Old cursors age out within the TTL.
 */
@Component
public class SignedCursor {

    private static final Logger log = LoggerFactory.getLogger(SignedCursor.class);

    private static final String HMAC_ALGORITHM = "HmacSHA256";
    private static final int MAC_LENGTH = 16;
    private static final String VERSION = "1";
    private static final String SEPARATOR = "|";
    private static final String NULL_MARKER = "-";

    private final SecretKeySpec currentKey;
    private final SecretKeySpec previousKey;
    private final Duration ttl;
    private final Clock clock;

    public SignedCursor(NexoraProperties properties, Clock clock) {
        NexoraProperties.Cursor config = properties.cursor();
        this.currentKey = keyOf(config.signingKey().reveal());
        this.previousKey = config.previousSigningKey() == null || config.previousSigningKey().isEmpty()
                ? null
                : keyOf(config.previousSigningKey().reveal());
        this.ttl = config.ttl();
        this.clock = clock;
    }

    /** Encodes a cursor for the wire. */
    public String encode(Cursor cursor) {
        String payload = String.join(SEPARATOR,
                VERSION,
                cursor.sortKey(),
                cursor.lastId().toString(),
                cursor.principalId() == null ? NULL_MARKER : cursor.principalId().toString(),
                cursor.endpointId(),
                cursor.filterHash(),
                String.valueOf(cursor.issuedAt().toEpochMilli()));

        byte[] payloadBytes = payload.getBytes(StandardCharsets.UTF_8);
        byte[] mac = sign(payloadBytes, currentKey);

        byte[] combined = new byte[MAC_LENGTH + payloadBytes.length];
        System.arraycopy(mac, 0, combined, 0, MAC_LENGTH);
        System.arraycopy(payloadBytes, 0, combined, MAC_LENGTH, payloadBytes.length);

        return Base64.getUrlEncoder().withoutPadding().encodeToString(combined);
    }

    /**
     * Decodes and fully validates a cursor.
     *
     * <p>Every failure — bad base64, bad signature, expired, wrong principal, wrong endpoint, changed
     * filters — produces the same {@code INVALID_CURSOR}. The specific reason is logged at debug and
     * never returned, so a caller cannot use the error to learn whether a cursor was merely stale or
     * genuinely forged.
     *
     * @param encoded    the wire value, or {@code null}/blank for the first page
     * @param principalId the current caller, or {@code null} when anonymous
     * @param endpointId  the endpoint asking
     * @param filterHash  hash of the current sort and filter parameters
     * @return the cursor, or empty for the first page
     * @throws NexoraException {@code INVALID_CURSOR} when a value was supplied but is not usable
     */
    public Optional<Cursor> decode(String encoded,
                                   UUID principalId,
                                   String endpointId,
                                   String filterHash) {
        if (encoded == null || encoded.isBlank()) {
            return Optional.empty();
        }

        byte[] combined;
        try {
            combined = Base64.getUrlDecoder().decode(encoded);
        } catch (IllegalArgumentException e) {
            throw invalid("malformed base64");
        }

        if (combined.length <= MAC_LENGTH) {
            throw invalid("truncated");
        }

        byte[] presentedMac = new byte[MAC_LENGTH];
        byte[] payloadBytes = new byte[combined.length - MAC_LENGTH];
        System.arraycopy(combined, 0, presentedMac, 0, MAC_LENGTH);
        System.arraycopy(combined, MAC_LENGTH, payloadBytes, 0, payloadBytes.length);

        if (!verify(payloadBytes, presentedMac)) {
            throw invalid("signature mismatch");
        }

        String[] parts = new String(payloadBytes, StandardCharsets.UTF_8).split("\\" + SEPARATOR, -1);
        if (parts.length != 7 || !VERSION.equals(parts[0])) {
            throw invalid("unsupported payload shape");
        }

        Cursor cursor;
        try {
            cursor = new Cursor(
                    parts[1],
                    UUID.fromString(parts[2]),
                    NULL_MARKER.equals(parts[3]) ? null : UUID.fromString(parts[3]),
                    parts[4],
                    parts[5],
                    Instant.ofEpochMilli(Long.parseLong(parts[6])));
        } catch (RuntimeException e) {
            throw invalid("unparseable payload");
        }

        if (cursor.issuedAt().plus(ttl).isBefore(clock.instant())) {
            throw invalid("expired");
        }

        if (!cursor.matches(principalId, endpointId, filterHash)) {
            // The interesting case: a valid, unexpired, correctly-signed cursor presented by the wrong
            // account or against the wrong endpoint. Logged at warn because it is a signal, not noise.
            log.warn("Cursor rejected: bound to a different principal, endpoint or filter set "
                            + "(endpoint={}, presentedBy={})", endpointId, principalId);
            throw invalid("binding mismatch");
        }

        return Optional.of(cursor);
    }

    /**
     * Stable hash of the parameters that shape a query.
     *
     * <p>Included in the signature so that changing the sort order mid-pagination invalidates the
     * cursor rather than returning a page that is inconsistent with the previous one.
     */
    public static String filterHash(Object... parts) {
        StringBuilder builder = new StringBuilder();
        for (Object part : parts) {
            builder.append(part == null ? NULL_MARKER : part.toString()).append('\u001f');
        }
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(builder.toString().getBytes(StandardCharsets.UTF_8));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(
                    java.util.Arrays.copyOf(digest, 8));
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    // ------------------------------------------------------------------ internals

    private boolean verify(byte[] payload, byte[] presentedMac) {
        if (MessageDigest.isEqual(sign(payload, currentKey), presentedMac)) {
            return true;
        }
        // Accept the previous key so a rotation does not break cursors already handed to clients.
        return previousKey != null && MessageDigest.isEqual(sign(payload, previousKey), presentedMac);
    }

    private static byte[] sign(byte[] payload, SecretKeySpec key) {
        try {
            Mac mac = Mac.getInstance(HMAC_ALGORITHM);
            mac.init(key);
            byte[] full = mac.doFinal(payload);
            return java.util.Arrays.copyOf(full, MAC_LENGTH);
        } catch (Exception e) {
            throw new IllegalStateException("Failed to compute cursor MAC", e);
        }
    }

    private static SecretKeySpec keyOf(String secret) {
        return new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), HMAC_ALGORITHM);
    }

    private static NexoraException invalid(String reason) {
        log.debug("Cursor rejected: {}", reason);
        return new NexoraException(ErrorCode.INVALID_CURSOR);
    }
}
