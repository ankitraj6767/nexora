package com.nexora.auth.domain;

import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.http.SafeHttpClient;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Refuses a new password that appears in a known breach, via the Pwned Passwords range API.
 *
 * <h2>k-anonymity: the password never leaves the process</h2>
 * The password is SHA-1 hashed locally and only the first five hex characters are sent; the API answers with every
 * suffix under that prefix (hundreds) and the comparison happens here. {@code Add-Padding: true} makes the service pad
 * each answer with zero-count decoys, so the response size does not narrow down which suffix was of interest. SHA-1 is
 * the API's format, not a choice about password storage — nothing here is stored.
 *
 * <h2>Fails open, deliberately</h2>
 * Sign-up, password change and reset must never depend on a third party being up. A timeout (2s), a transport error,
 * a non-2xx or an unparseable body lets the password through, logs, and counts
 * {@code nexora_breached_password_check_total{outcome="unavailable"}} — so an outage is visible without being an
 * outage of ours. The local deny-list in {@link PasswordPolicy} still applies either way.
 *
 * <p>The refusal is {@code PASSWORD_BREACHED}, the same shape the deny-list produces, so clients need nothing new.
 */
@Component
@EnableConfigurationProperties(BreachedPasswordProperties.class)
public class BreachedPasswordCheck {

    private static final Logger log = LoggerFactory.getLogger(BreachedPasswordCheck.class);

    /** What a call established. Only {@code CHECKED} is worth recording on the credential. */
    public enum Result { CHECKED, SKIPPED, UNAVAILABLE }

    /** The network seam: returns the range body for a 5-character prefix, or empty on a non-2xx. */
    @FunctionalInterface
    interface RangeClient {
        Optional<String> range(String prefix) throws IOException, InterruptedException;
    }

    private final BreachedPasswordProperties properties;
    private final MeterRegistry meters;
    private final RangeClient client;

    @Autowired
    public BreachedPasswordCheck(BreachedPasswordProperties properties, ObjectProvider<MeterRegistry> meters) {
        this(properties, meters.getIfAvailable(SimpleMeterRegistry::new), http(properties,
                meters.getIfAvailable(SimpleMeterRegistry::new)));
    }

    BreachedPasswordCheck(BreachedPasswordProperties properties, MeterRegistry meters, RangeClient client) {
        this.properties = properties;
        this.meters = meters;
        this.client = client;
        log.info("Breached-password check: {}", properties.enabled()
                ? "ENABLED (threshold " + properties.minimumCount() + ", timeout " + properties.timeout() + ")"
                : "DISABLED");
    }

    public boolean enabled() {
        return properties.enabled();
    }

    /**
     * Checks a candidate password.
     *
     * @return {@code CHECKED} when the service answered and the password is not in it
     * @throws NexoraException {@code PASSWORD_BREACHED} when it appears at least {@code minimum-count} times
     */
    public Result check(String password) {
        if (!properties.enabled() || password == null || password.isEmpty()) {
            return Result.SKIPPED;
        }
        String hash = sha1Hex(password);
        String prefix = hash.substring(0, 5);
        String suffix = hash.substring(5);

        long occurrences;
        try {
            Optional<String> body = client.range(prefix);
            if (body.isEmpty()) {
                return unavailable("non-2xx response");
            }
            occurrences = occurrencesOf(suffix, body.get());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return unavailable("interrupted");
        } catch (IOException | RuntimeException e) {
            // RuntimeException covers a refused request and a malformed body. Never the password in the message.
            return unavailable(e.getClass().getSimpleName());
        }

        if (occurrences >= properties.minimumCount()) {
            count("breached");
            throw new NexoraException(ErrorCode.PASSWORD_BREACHED);
        }
        count("clean");
        return Result.CHECKED;
    }

    /**
     * The count for one suffix in a range body of {@code SUFFIX:COUNT} lines. Padding lines carry a count of 0.
     *
     * <p>Parsed by hand rather than split by regex: the body is a third party's, and nothing about it is trusted.
     */
    static long occurrencesOf(String suffix, String body) {
        int start = 0;
        int length = body.length();
        while (start < length) {
            int end = body.indexOf('\n', start);
            if (end < 0) {
                end = length;
            }
            int colon = body.indexOf(':', start);
            if (colon > start && colon < end
                    && body.regionMatches(true, start, suffix, 0, suffix.length())
                    && colon - start == suffix.length()) {
                return Long.parseLong(body.substring(colon + 1, end).strip());
            }
            start = end + 1;
        }
        return 0;
    }

    private Result unavailable(String reason) {
        log.warn("Breached-password check unavailable ({}); password allowed without it", reason);
        count("unavailable");
        return Result.UNAVAILABLE;
    }

    private void count(String outcome) {
        meters.counter("nexora_breached_password_check_total", "outcome", outcome).increment();
    }

    static String sha1Hex(String password) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-1").digest(password.getBytes(StandardCharsets.UTF_8));
            return Hashing.toHex(digest).toUpperCase(Locale.ROOT);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-1 is required by every JRE", e);
        }
    }

    private static RangeClient http(BreachedPasswordProperties properties, MeterRegistry meters) {
        SafeHttpClient http = new SafeHttpClient(meters,
                new SafeHttpClient.Settings(false, Set.of(443), properties.timeout()));
        Map<String, String> headers = Map.of("Add-Padding", "true", "User-Agent", "Nexora-PasswordCheck/1.0");
        return prefix -> http.getText(properties.rangeUrl() + prefix, headers);
    }
}
