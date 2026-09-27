package com.nexora.security.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.signal.SecuritySignals;
import com.nexora.platform.security.signal.SignalType;
import com.nexora.security.infrastructure.AccountRiskStore;
import com.nexora.security.infrastructure.SecuritySignalStore;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadLocalRandom;

/**
 * The {@link SecuritySignals} sink: an in-memory coalescing buffer, flushed to {@code security_signal} every second.
 *
 * <h2>Why a buffer</h2>
 * {@link #record} runs on request threads — inside the rate limiter, the login path, the post composer — and the
 * interface promises it never throws and never blocks on I/O. So it only touches a {@link ConcurrentHashMap}. A
 * scheduled flush drains the map and upserts in one transaction. Signals with the same dedupe key inside one flush
 * interval merge in memory (occurrences add up), so a flood of refusals from one bucket costs one map entry and one
 * upsert per second, not one row per refusal.
 *
 * <h2>Bounded</h2>
 * At most {@code nexora.risk.signals.buffer-max} distinct keys are held. Beyond that a <em>new</em> key is dropped
 * and counted ({@code nexora_security_signal_dropped_total}); an existing key still accumulates. A process crash
 * loses at most one interval of signals, which is the accepted cost of never slowing the request down.
 *
 * <h2>Sampling</h2>
 * Rate-limit refusals are the one producer that fires at request rate. The first refusal for a bucket in each flush
 * interval is always kept; repeats inside the interval are kept with probability
 * {@code nexora.risk.signals.rate-limit-sample-rate}. The default is 1.0 (keep everything, coalesced).
 *
 * <h2>Derived detection</h2>
 * After each flush, accounts that recorded an {@code ACCOUNT_SECURITY_CHANGE} are checked for the takeover shape — a
 * new-device sign-in, a credential change and a contact change inside {@code ato-window} — and an
 * {@code ATO_SEQUENCE} signal is raised once per account per day. Every account that received a signal is marked
 * stale for {@link RiskRecomputeWorker}.
 */
@Service
@EnableConfigurationProperties(RiskProperties.class)
public class SecuritySignalService implements SecuritySignals {

    private static final Logger log = LoggerFactory.getLogger(SecuritySignalService.class);

    private static final int MAX_DETAIL_ENTRIES = 8;
    private static final int MAX_DETAIL_VALUE = 64;

    private static final Set<String> CREDENTIAL_KINDS = Set.of("PASSWORD_CHANGED", "PASSWORD_RESET",
            "SECOND_FACTOR_REMOVED", "RECOVERY_CODES_REGENERATED");
    private static final Set<String> CONTACT_KINDS = Set.of("PRIMARY_EMAIL_CHANGED", "PHONE_NUMBER_CHANGED",
            "CONNECTED_ACCOUNT_CHANGED");

    private final SecuritySignalStore store;
    private final AccountRiskStore risk;
    private final TransactionTemplate tx;
    private final RiskProperties config;
    private final MeterRegistry meters;
    private final Clock clock;
    private final String pepper;

    private final ConcurrentHashMap<String, Pending> buffer = new ConcurrentHashMap<>();

    public SecuritySignalService(SecuritySignalStore store,
                                 AccountRiskStore risk,
                                 TransactionTemplate tx,
                                 RiskProperties config,
                                 MeterRegistry meters,
                                 Clock clock,
                                 NexoraProperties properties) {
        this.store = store;
        this.risk = risk;
        this.tx = tx;
        this.config = config;
        this.meters = meters;
        this.clock = clock;
        this.pepper = properties.secrets().contactLookupPepper().reveal();
    }

    @Override
    public void record(Signal signal) {
        try {
            if (signal == null || (signal.subjectUserId() == null && signal.subjectKey() == null)) {
                return;
            }
            String key = signal.dedupeKey() == null
                    ? "once:" + Uuid7.generate()
                    // Keyed, not a bare digest: producer keys can hold an address, and an unkeyed SHA-256 of
                    // "STUFFING:<ipv4>:<hour>" is enumerable offline.
                    : Hashing.toHex(Hashing.hmacSha256(pepper, "dedupe:" + signal.dedupeKey()));
            Pending existing = buffer.get(key);
            if (existing != null) {
                if (signal.type() == SignalType.RATE_LIMIT_VIOLATION
                        && config.signals().rateLimitSampleRate() < 1.0
                        && ThreadLocalRandom.current().nextDouble() >= config.signals().rateLimitSampleRate()) {
                    meters.counter("nexora_security_signal_sampled_out_total").increment();
                    return;
                }
                existing.bump(signal.score(), clock.instant());
                return;
            }
            if (buffer.size() >= config.signals().bufferMax()) {
                meters.counter("nexora_security_signal_dropped_total", "type", signal.type().name()).increment();
                return;
            }
            Instant now = clock.instant();
            buffer.merge(key, new Pending(signal, signal.dedupeKey() == null ? null : key, now),
                    (a, b) -> {
                        a.bump(b.signal.score(), now);
                        return a;
                    });
        } catch (RuntimeException e) {
            // The contract: a signal is an observation, and losing one must never fail the request observing it.
            log.debug("Dropped a {} signal: {}", signal == null ? null : signal.type(), e.getMessage());
        }
    }

    /** Drains the buffer. Package-visible so tests can flush synchronously. */
    @Scheduled(fixedDelayString = "${nexora.risk.signals.flush-interval:PT1S}",
            initialDelayString = "${nexora.risk.signals.flush-interval:PT1S}")
    public void flush() {
        if (buffer.isEmpty()) {
            return;
        }
        List<Pending> drained = new ArrayList<>(buffer.size());
        for (String key : new ArrayList<>(buffer.keySet())) {
            Pending pending = buffer.remove(key);
            if (pending != null) {
                drained.add(pending);
            }
        }
        if (drained.isEmpty()) {
            return;
        }
        try {
            Set<UUID> securityChanges = new HashSet<>();
            tx.executeWithoutResult(status -> {
                Set<UUID> touched = new HashSet<>();
                Instant expires = clock.instant().plus(config.signals().retention());
                for (Pending pending : drained) {
                    Signal s = pending.signal;
                    store.upsert(Uuid7.generate(), s.type().name(), s.subjectUserId(),
                            s.subjectUserId() == null ? subjectHash(s.subjectKey()) : null,
                            pending.maxScore, s.detector() == null ? "unknown" : truncate(s.detector(), 64),
                            sanitise(s.detail()), pending.dedupeHash, pending.occurrences,
                            pending.firstSeen, pending.lastSeen, expires);
                    meters.counter("nexora_security_signal_total", "type", s.type().name())
                            .increment(pending.occurrences);
                    if (s.subjectUserId() != null) {
                        touched.add(s.subjectUserId());
                        if (s.type() == SignalType.ACCOUNT_SECURITY_CHANGE) {
                            securityChanges.add(s.subjectUserId());
                        }
                    }
                }
                risk.markStale(touched);
            });
            for (UUID userId : securityChanges) {
                detectTakeoverSequence(userId);
            }
        } catch (RuntimeException e) {
            meters.counter("nexora_security_signal_flush_failures_total").increment();
            log.warn("Could not flush {} security signal(s): {}", drained.size(), e.getMessage());
        }
    }

    /** The hashed form of a non-account subject, as stored and as queried. */
    public byte[] subjectHash(String subjectKey) {
        return subjectKey == null ? null : Hashing.hmacSha256(pepper, "signal:" + subjectKey);
    }

    /** Signals waiting to be flushed. For metrics and tests. */
    public int pending() {
        return buffer.size();
    }

    private void detectTakeoverSequence(UUID userId) {
        Instant since = clock.instant().minus(config.signals().atoWindow());
        List<String> kinds = store.securityChangeKindsSince(userId, since);
        boolean newDevice = kinds.contains("NEW_DEVICE_SIGN_IN");
        boolean credential = kinds.stream().anyMatch(CREDENTIAL_KINDS::contains);
        boolean contact = kinds.stream().anyMatch(CONTACT_KINDS::contains);
        if (newDevice && credential && contact) {
            String day = LocalDate.now(clock.withZone(ZoneOffset.UTC)).toString();
            record(Signal.about(SignalType.ATO_SEQUENCE, userId, 0.8, "ato-sequence",
                    Map.of("window", config.signals().atoWindow().toString()),
                    "ATO:" + userId + ":" + day));
            log.warn("Account takeover sequence observed on {} (new device + credential + contact change)", userId);
        }
    }

    private static Map<String, String> sanitise(Map<String, String> detail) {
        Map<String, String> out = new LinkedHashMap<>();
        if (detail == null) {
            return out;
        }
        for (Map.Entry<String, String> entry : detail.entrySet()) {
            if (out.size() >= MAX_DETAIL_ENTRIES) {
                break;
            }
            if (entry.getKey() == null || entry.getValue() == null) {
                continue;
            }
            out.put(truncate(entry.getKey(), 32), truncate(entry.getValue(), MAX_DETAIL_VALUE));
        }
        return out;
    }

    private static String truncate(String value, int max) {
        String clean = new String(value.getBytes(StandardCharsets.UTF_8), StandardCharsets.UTF_8);
        return clean.length() > max ? clean.substring(0, max) : clean;
    }

    /** One buffered key. Mutated under the map's per-key atomicity or by the single flushing thread. */
    private static final class Pending {
        final Signal signal;
        final String dedupeHash;
        final Instant firstSeen;
        volatile Instant lastSeen;
        volatile int occurrences = 1;
        volatile double maxScore;

        Pending(Signal signal, String dedupeHash, Instant now) {
            this.signal = signal;
            this.dedupeHash = dedupeHash;
            this.firstSeen = now;
            this.lastSeen = now;
            this.maxScore = signal.score();
        }

        synchronized void bump(double score, Instant now) {
            occurrences = occurrences == Integer.MAX_VALUE ? occurrences : occurrences + 1;
            maxScore = Math.max(maxScore, score);
            lastSeen = now;
        }
    }
}
