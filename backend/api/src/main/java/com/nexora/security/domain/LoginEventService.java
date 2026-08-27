package com.nexora.security.domain;

import com.nexora.platform.id.Uuid7;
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
import java.util.UUID;

@Service
public class LoginEventService implements LoginEventRecorder {

    private final LoginEventRepository events;
    private final Clock clock;

    public LoginEventService(LoginEventRepository events, Clock clock) {
        this.events = events;
        this.clock = clock;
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

        return new RecordedAttempt(eventId, newDevice);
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
