package com.nexora.platform.logging;

import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Masks sensitive values before anything is logged, serialised into an event payload, or written to
 * an audit {@code beforeState}/{@code afterState}.
 *
 * <p>This is a deny-list, and a deny-list is the wrong shape for a security control in general. It is
 * used here deliberately as <b>defence in depth</b>: the primary control is that we never pass a
 * secret or a message body to a logger in the first place. This class exists to catch the mistake,
 * not to be the plan.
 *
 * <p>Two matching strategies:
 * <ul>
 *   <li><b>By field name</b> — for structured maps, which is how audit state and event payloads are
 *       represented. Substring matching on a lower-cased key, so {@code passwordHash},
 *       {@code refreshToken} and {@code user_email} are all caught.</li>
 *   <li><b>By value shape</b> — for free-form strings, which is where an accidental interpolation
 *       shows up. Catches bearer tokens, JWTs, presigned-URL signatures, private-key blocks and
 *       email addresses.</li>
 * </ul>
 *
 * <p>Covered by {@code RedactorTest}, which is one of the tests named against
 * {@code THREAT_MODEL.md} T-24.
 */
public final class Redactor {

    public static final String MASK = "***";

    /**
     * Field-name fragments whose values are never logged.
     *
     * <p>{@code body} and {@code text} are here because a post body or a message body must never
     * reach a log line — that is a privacy leak even though it is not a credential.
     */
    private static final Set<String> DENIED_NAME_FRAGMENTS = Set.of(
            // credentials and secrets
            "password", "passwd", "secret", "token", "credential", "authorization",
            "apikey", "api_key", "privatekey", "private_key", "signature", "salt", "pepper",
            "sessionkey", "session_key", "cookie", "csrf", "otp", "recoverycode", "recovery_code",
            "totp", "mfa", "seed", "nonce",
            // personal identifiers
            "email", "phone", "e164", "msisdn", "birthdate", "birth_date", "dob",
            "ssn", "aadhaar", "pan", "passport",
            // user content
            "body", "messagebody", "message_body", "content", "caption", "bio", "detail",
            "statement", "rationale", "justification", "query",
            // capability-bearing URLs
            "uploadurl", "upload_url", "signedurl", "signed_url", "presigned", "url", "uri",
            // location
            "latitude", "longitude", "lat", "lon", "coordinates", "ipaddress", "ip_address");

    /** Names that look sensitive by the rules above but are safe and useful to log. */
    private static final Set<String> ALLOWED_NAMES = Set.of(
            "requestid", "request_id", "correlationid", "correlation_id",
            "bodylength", "body_length", "contentlength", "content_length", "contenttype",
            "content_type", "emailverified", "email_verified", "phoneverified", "phone_verified",
            "hasbody", "has_body", "urlcount", "url_count", "tokentype", "token_type",
            "mfaenabled", "mfa_enabled", "mfarequired", "mfa_required",
            "justificationprovided", "justification_provided", "querylength", "query_length");

    private static final List<Pattern> VALUE_PATTERNS = List.of(
            // Bearer <token>
            Pattern.compile("(?i)\\bbearer\\s+[A-Za-z0-9._~+/=-]{8,}"),
            // JWT: three base64url segments
            Pattern.compile("\\beyJ[A-Za-z0-9_-]{4,}\\.[A-Za-z0-9_-]{4,}\\.[A-Za-z0-9_-]{4,}\\b"),
            // AWS SigV4 query signature on a presigned URL
            Pattern.compile("(?i)X-Amz-Signature=[A-Fa-f0-9]{16,}"),
            // PEM blocks
            Pattern.compile("(?s)-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----"),
            // Email addresses
            Pattern.compile("\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b"),
            // Anything that self-describes as a secret in a key=value string
            Pattern.compile("(?i)\\b(password|secret|token|api[_-]?key)\\s*[=:]\\s*\\S+"));

    private Redactor() {
    }

    /** True when a field with this name must have its value masked. */
    public static boolean isSensitiveName(String name) {
        if (name == null || name.isBlank()) {
            return false;
        }
        String normalised = name.toLowerCase(Locale.ROOT).replace("-", "");
        if (ALLOWED_NAMES.contains(normalised)) {
            return false;
        }
        return DENIED_NAME_FRAGMENTS.stream().anyMatch(normalised::contains);
    }

    /** Masks a value if its field name is sensitive; otherwise redacts by value shape. */
    public static Object redactField(String name, Object value) {
        if (value == null) {
            return null;
        }
        if (isSensitiveName(name)) {
            return MASK;
        }
        return redactValue(value);
    }

    /**
     * Recursively redacts a structured payload.
     *
     * <p>Used for audit {@code beforeState}/{@code afterState} and for anything serialised into a
     * domain-event payload. Preserves key order so a diff of two redacted states stays readable.
     */
    @SuppressWarnings("unchecked")
    public static Object redactValue(Object value) {
        if (value == null) {
            return null;
        }
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> out = new LinkedHashMap<>();
            map.forEach((k, v) -> {
                String key = String.valueOf(k);
                out.put(key, isSensitiveName(key) ? MASK : redactValue(v));
            });
            return out;
        }
        if (value instanceof Iterable<?> iterable) {
            java.util.List<Object> out = new java.util.ArrayList<>();
            iterable.forEach(item -> out.add(redactValue(item)));
            return out;
        }
        if (value instanceof Object[] array) {
            return Arrays.stream(array).map(Redactor::redactValue).toList();
        }
        if (value instanceof CharSequence text) {
            return redactText(text.toString());
        }
        return value;
    }

    /** Applies value-shape redaction to free-form text. */
    public static String redactText(String text) {
        if (text == null || text.isEmpty()) {
            return text;
        }
        String result = text;
        for (Pattern pattern : VALUE_PATTERNS) {
            result = pattern.matcher(result).replaceAll(MASK);
        }
        return result;
    }

    /**
     * Masks all but the last {@code visible} characters — for the rare case where a partial value is
     * genuinely useful in an operational log (a support agent confirming which card or which handle),
     * and the full value is not.
     */
    public static String partial(String value, int visible) {
        if (value == null || value.isEmpty()) {
            return value;
        }
        if (value.length() <= visible) {
            return MASK;
        }
        return MASK + value.substring(value.length() - visible);
    }
}
