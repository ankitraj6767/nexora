package com.nexora.identity.domain;

import com.nexora.identity.infrastructure.SignupAttemptRepository;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.security.signal.SecuritySignals;
import com.nexora.platform.security.signal.SignalType;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.InetAddress;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Registration clustering, from {@code identity_signup_attempt}.
 *
 * <p>Run after each signup attempt is recorded, whatever its outcome — a run cycling through addresses produces mostly
 * refusals, and counting successes only would see nothing. Two detectors, both over
 * {@code nexora.risk.signals.signup-cluster-window}:
 * <ul>
 *   <li><b>{@code REGISTRATION_CLUSTER}</b>: {@code signup-cluster-size} or more attempts from one IPv4 /24 or IPv6
 *       /48. A campus or a carrier NAT produces this legitimately, which is why the default weight is modest.</li>
 *   <li><b>{@code SIGNUP_VELOCITY_DEVICE}</b>: the same count from one device id or one client fingerprint. Far less
 *       ambiguous: one phone does not have five owners in a day.</li>
 * </ul>
 * The signal is about the new account when one was created (so its score starts where the evidence puts it) and about
 * the hashed network or device otherwise. Detail carries counts only — never the address.
 */
@Component
public class SignupClusterDetector {

    private static final Logger log = LoggerFactory.getLogger(SignupClusterDetector.class);

    private final SignupAttemptRepository attempts;
    private final ObjectProvider<SecuritySignals> signals;
    private final Clock clock;
    private final int clusterSize;
    private final Duration window;

    public SignupClusterDetector(SignupAttemptRepository attempts,
                                 ObjectProvider<SecuritySignals> signals,
                                 Clock clock,
                                 @Value("${nexora.risk.signals.signup-cluster-size:3}") int clusterSize,
                                 @Value("${nexora.risk.signals.signup-cluster-window:PT24H}") Duration window) {
        this.attempts = attempts;
        this.signals = signals;
        this.clock = clock;
        this.clusterSize = Math.max(2, clusterSize);
        this.window = window;
    }

    /** Never throws: a detector must not fail the signup it is observing. */
    public void observe(UUID newUserId, String ipAddress, byte[] deviceIdHash, String clientFingerprint) {
        SecuritySignals sink = signals.getIfAvailable();
        if (sink == null) {
            return;
        }
        try {
            Instant since = clock.instant().minus(window);
            String day = clock.instant().toString().substring(0, 10);
            Optional<String> network = networkOf(ipAddress);
            if (network.isPresent()) {
                long count = attempts.countByNetworkPrefixSince(network.get() + "%", since);
                if (count >= clusterSize) {
                    record(sink, SignalType.REGISTRATION_CLUSTER, newUserId, "net:" + network.get(),
                            Math.min(1.0, 0.2 + 0.1 * (count - clusterSize)), count, "network");
                }
            }
            long byDevice = deviceIdHash == null ? 0 : attempts.countByDeviceSince(deviceIdHash, since);
            long byFingerprint = clientFingerprint == null || clientFingerprint.isBlank()
                    ? 0 : attempts.countByFingerprintSince(clientFingerprint, since);
            long velocity = Math.max(byDevice, byFingerprint);
            if (velocity >= clusterSize) {
                String key = deviceIdHash != null && byDevice >= byFingerprint
                        ? "dev:" + Hashing.toHex(deviceIdHash)
                        : "fp:" + clientFingerprint;
                record(sink, SignalType.SIGNUP_VELOCITY_DEVICE, newUserId, key,
                        Math.min(1.0, 0.4 + 0.1 * (velocity - clusterSize)), velocity,
                        byDevice >= byFingerprint ? "device" : "fingerprint");
            }
            log.debug("Signup cluster check done for {} ({})", newUserId, day);
        } catch (RuntimeException e) {
            log.debug("Signup cluster detection skipped: {}", e.getMessage());
        }
    }

    private void record(SecuritySignals sink, SignalType type, UUID newUserId, String subjectKey, double score,
                        long count, String basis) {
        long hour = clock.instant().getEpochSecond() / 3600;
        String dedupe = newUserId != null
                ? type.name() + ":" + newUserId
                : type.name() + ":" + subjectKey + ":" + hour;
        sink.record(new SecuritySignals.Signal(type, newUserId, newUserId == null ? subjectKey : null, score,
                "signup-cluster", Map.of("attempts", Long.toString(count), "basis", basis,
                "window", window.toString()), dedupe));
    }

    /**
     * The text prefix of the /24 (IPv4: {@code "10.1.2."}) or /48 (IPv6: the first three groups and a colon, in
     * Java's uncompressed form, which is what the servlet container reports and what the column holds). Empty for
     * anything that is not a literal address.
     */
    static Optional<String> networkOf(String ip) {
        if (ip == null || ip.isBlank() || ip.length() > 45 || !ip.chars().allMatch(c ->
                (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') || c == ':' || c == '.')) {
            return Optional.empty();
        }
        try {
            // Only literal addresses reach here (the shape check above), so this performs no DNS lookup.
            InetAddress address = InetAddress.getByName(ip);
            String canonical = address.getHostAddress();
            char separator = address.getAddress().length == 4 ? '.' : ':';
            // Three groups either way: 3 × 8 bits is the /24, 3 × 16 bits the /48.
            int index = -1;
            for (int i = 0; i < 3; i++) {
                index = canonical.indexOf(separator, index + 1);
                if (index < 0) {
                    return Optional.empty();
                }
            }
            return Optional.of(canonical.substring(0, index + 1));
        } catch (Exception e) {
            return Optional.empty();
        }
    }
}
