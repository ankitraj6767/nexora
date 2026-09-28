package com.nexora.auth.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** The Pwned Passwords check, through its network seam. Nothing here reaches the network. */
@DisplayName("breached-password check")
class BreachedPasswordCheckTest {

    /** SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8. */
    private static final String PASSWORD = "password";
    private static final String PREFIX = "5BAA6";
    private static final String SUFFIX = "1E4C9B93F3F0682250B6CF8331B7EE68FD8";

    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private final List<String> requested = new ArrayList<>();

    @Test
    @DisplayName("sends only the five-character prefix, and refuses a listed password with PASSWORD_BREACHED")
    void refusesABreachedPassword() {
        BreachedPasswordCheck check = check(1, prefix -> Optional.of(
                "0018A45C4D1DEF81644B54AB7F969B88D65:0\r\n" + SUFFIX.toLowerCase() + ":3861493\r\n"));

        assertThatThrownBy(() -> check.check(PASSWORD))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.PASSWORD_BREACHED));
        assertThat(requested).containsExactly(PREFIX);
        assertThat(counter("breached")).isEqualTo(1.0);
    }

    @Test
    @DisplayName("a password absent from the range, or present only as zero-count padding, passes and is CHECKED")
    void passesAnUnlistedPassword() {
        BreachedPasswordCheck check = check(1, prefix -> Optional.of(
                "0018A45C4D1DEF81644B54AB7F969B88D65:12\n" + SUFFIX + ":0\n"));

        assertThat(check.check(PASSWORD)).isEqualTo(BreachedPasswordCheck.Result.CHECKED);
        assertThat(counter("clean")).isEqualTo(1.0);
    }

    @Test
    @DisplayName("the threshold is configurable")
    void honoursTheThreshold() {
        BreachedPasswordCheck check = check(5, prefix -> Optional.of(SUFFIX + ":4\n"));

        assertThat(check.check(PASSWORD)).isEqualTo(BreachedPasswordCheck.Result.CHECKED);
    }

    @Test
    @DisplayName("fails open on a timeout, a transport error, a non-2xx and a malformed body")
    void failsOpen() {
        assertThat(check(1, prefix -> {
            throw new HttpTimeoutException("request timed out");
        }).check(PASSWORD)).isEqualTo(BreachedPasswordCheck.Result.UNAVAILABLE);
        assertThat(check(1, prefix -> {
            throw new IOException("connection reset");
        }).check(PASSWORD)).isEqualTo(BreachedPasswordCheck.Result.UNAVAILABLE);
        assertThat(check(1, prefix -> Optional.empty()).check(PASSWORD))
                .isEqualTo(BreachedPasswordCheck.Result.UNAVAILABLE);
        assertThat(check(1, prefix -> Optional.of(SUFFIX + ":lots\n")).check(PASSWORD))
                .isEqualTo(BreachedPasswordCheck.Result.UNAVAILABLE);

        assertThat(counter("unavailable")).isEqualTo(4.0);
    }

    @Test
    @DisplayName("disabled means no request at all")
    void disabledSkips() {
        BreachedPasswordCheck check = new BreachedPasswordCheck(
                new BreachedPasswordProperties(false, null, null, 1), meters, prefix -> {
                    requested.add(prefix);
                    return Optional.empty();
                });

        assertThat(check.check(PASSWORD)).isEqualTo(BreachedPasswordCheck.Result.SKIPPED);
        assertThat(requested).isEmpty();
    }

    @Test
    @DisplayName("defaults: 2s timeout, threshold 1, the public range URL")
    void defaults() {
        BreachedPasswordProperties properties = new BreachedPasswordProperties(true, null, null, 0);

        assertThat(properties.timeout()).isEqualTo(Duration.ofSeconds(2));
        assertThat(properties.minimumCount()).isEqualTo(1);
        assertThat(properties.rangeUrl()).isEqualTo("https://api.pwnedpasswords.com/range/");
        assertThat(BreachedPasswordCheck.sha1Hex(PASSWORD)).isEqualTo(PREFIX + SUFFIX);
    }

    private BreachedPasswordCheck check(int threshold, BreachedPasswordCheck.RangeClient client) {
        return new BreachedPasswordCheck(new BreachedPasswordProperties(true, null, Duration.ofSeconds(2), threshold),
                meters, prefix -> {
                    requested.add(prefix);
                    return client.range(prefix);
                });
    }

    private double counter(String outcome) {
        var counter = meters.find("nexora_breached_password_check_total").tag("outcome", outcome).counter();
        return counter == null ? 0 : counter.count();
    }
}
