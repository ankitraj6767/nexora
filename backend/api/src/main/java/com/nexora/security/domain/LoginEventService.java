package com.nexora.security.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.signal.SecuritySignals;
import com.nexora.platform.security.signal.SignalType;
import com.nexora.platform.web.RequestContext;
import com.nexora.security.api.LoginEventRecorder;
import com.nexora.security.infrastructure.LoginEventRepository;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Service
public class LoginEventService implements LoginEventRecorder {

    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(LoginEventService.class);

    private final LoginEventRepository events;
    private final Clock clock;
    private final org.springframework.beans.factory.ObjectProvider<SecuritySignals> signals;
    private final RiskProperties config;

    public LoginEventService(LoginEventRepository events, Clock clock,
                             org.springframework.beans.factory.ObjectProvider<SecuritySignals> signals,
                             RiskProperties config) {
        this.events = events;
        this.clock = clock;
        this.signals = signals;
        this.config = config;
    }

    /**
     * {@code REQUIRES_NEW} on purpose.
     *
     * <p>A failed login throws, which rolls back the request transaction. If this row were written in
     * that transaction it would disappear with it — and the failures are the entire point of the table.
     * A separate transaction means the evidence survives the rejection.
     */
    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public RecordedAttempt record(Attempt attempt) {
        Instant now = clock.instant();

        boolean newDevice = attempt.userId() != null
                && attempt.deviceIdHash() != null
                && !events.deviceSeenBefore(attempt.userId(), attempt.deviceIdHash());

        UUID eventId = Uuid7.generate();
        events.save(new LoginEventEntity(
                eventId,
                attempt.userId(),
                attempt.outcome(),
                attempt.failureReason(),
                attempt.method(),
                attempt.ipAddress(),
                attempt.approximateCity(),
                attempt.deviceIdHash(),
                attempt.platform(),
                attempt.appVersion(),
                newDevice,
                attempt.sessionId(),
                requestIdOrNull(),
                now));

        detect(attempt, now);
        return new RecordedAttempt(eventId, newDevice);
    }

    /**
     * The three sign-in detectors, run on the row just written. Never throws: the attempt is recorded whatever
     * happens here, and the sink itself is fire-and-forget.
     *
     * <ul>
     *   <li><b>Login-failure burst</b>: {@code login-failure-burst} password failures against one account inside
     *       {@code login-failure-window}. About the account, and evidence it is being <em>targeted</em>.</li>
     *   <li><b>Credential stuffing</b>: one address failing against {@code stuffing-accounts} distinct accounts inside
     *       {@code stuffing-window}. About the address (hashed), never an account.</li>
     *   <li><b>Suspicious login</b>: a <em>successful</em> sign-in from an address that is stuffing right now — the
     *       takeover signal, about the account that was just entered.</li>
     * </ul>
     */
    private void detect(Attempt attempt, Instant now) {
        SecuritySignals sink = signals == null ? null : signals.getIfAvailable();
        if (sink == null) {
            return;
        }
        try {
            RiskProperties.Signals tuning = config.signals();
            String outcome = String.valueOf(attempt.outcome());
            long hour = now.getEpochSecond() / 3600;
            String ip = attempt.ipAddress();
            if ("FAILED_CREDENTIALS".equals(outcome) && attempt.userId() != null) {
                long failures = events.countCredentialFailuresSince(attempt.userId(),
                        now.minus(tuning.loginFailureWindow()));
                if (failures >= tuning.loginFailureBurst()) {
                    sink.record(SecuritySignals.Signal.about(SignalType.LOGIN_FAILURE_BURST, attempt.userId(), 0.3,
                            "login-failures", Map.of("failures", Long.toString(failures),
                                    "window", tuning.loginFailureWindow().toString()),
                            "LOGIN_BURST:" + attempt.userId() + ":" + hour));
                }
            }
            boolean failure = "FAILED_CREDENTIALS".equals(outcome) || "FAILED_UNKNOWN_ACCOUNT".equals(outcome);
            if (ip == null || ip.isBlank()) {
                return;
            }
            if (failure) {
                long accounts = events.countDistinctFailedAccountsFromIpSince(ip, now.minus(tuning.stuffingWindow()));
                if (accounts >= tuning.stuffingAccounts()) {
                    sink.record(new SecuritySignals.Signal(SignalType.CREDENTIAL_STUFFING, null, "ip:" + ip, 0.7,
                            "login-failures", Map.of("accounts", Long.toString(accounts),
                                    "window", tuning.stuffingWindow().toString()),
                            "STUFFING:" + ip + ":" + hour));
                }
            } else if ("SUCCESS".equals(outcome) && attempt.userId() != null) {
                long accounts = events.countDistinctFailedAccountsFromIpSince(ip, now.minus(tuning.stuffingWindow()));
                if (accounts >= tuning.stuffingAccounts()) {
                    sink.record(SecuritySignals.Signal.about(SignalType.SUSPICIOUS_LOGIN, attempt.userId(), 0.6,
                            "login-from-stuffing-source", Map.of("failingAccountsFromSource", Long.toString(accounts)),
                            "SUSPICIOUS_LOGIN:" + attempt.userId() + ":" + hour));
                }
            }
        } catch (RuntimeException e) {
            log.debug("Sign-in detectors skipped: {}", e.getMessage());
        }
    }

    @Override
    @Transactional(readOnly = true)
    public boolean deviceKnown(UUID userId, byte[] deviceIdHash) {
        return userId != null && deviceIdHash != null && events.deviceSeenBefore(userId, deviceIdHash);
    }

    @Override
    @Transactional(readOnly = true)
    public long consecutiveFailures(UUID userId) {
        return events.countConsecutiveFailures(userId, Instant.EPOCH);
    }

    @Override
    @Transactional(readOnly = true)
    public List<Signin> recentSignins(UUID userId, int limit) {
        UUID currentSession = RequestContext.sessionId().orElse(null);
        return events.findRecentByUserId(userId, Limit.of(Math.min(limit, 50))).stream()
                .map(event -> new Signin(
                        event.getCreatedAt(),
                        event.getOutcome(),
                        event.getPlatform(),
                        event.getAppVersion(),
                        event.getApproximateCity(),
                        event.isNewDevice(),
                        currentSession != null && currentSession.equals(event.getSessionId())))
                .toList();
    }

    private static String requestIdOrNull() {
        String requestId = RequestContext.requestId();
        return "-".equals(requestId) ? null : requestId;
    }
}
