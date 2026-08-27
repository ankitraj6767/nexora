package com.nexora.auth.infrastructure;

import com.nexora.identity.domain.PrincipalLoaderImpl;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * Supplies the narrow session read that {@code identity}'s principal loader needs.
 *
 * <p>The dependency direction is {@code auth → identity}. Having {@code identity} query
 * {@code auth_session} directly would either reverse that (creating a cycle) or read another module's
 * table (breaking ownership). Instead {@code identity} declares the port it needs and {@code auth}
 * implements it — a one-method interface rather than an architectural compromise
 * ({@code MODULE_BOUNDARIES.md} §4, §5.1).
 */
@Service
public class SessionLookupAdapter implements PrincipalLoaderImpl.SessionLookup {

    private final SessionRepository sessions;

    public SessionLookupAdapter(SessionRepository sessions) {
        this.sessions = sessions;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<SessionState> find(UUID sessionId, UUID userId) {
        return sessions.findLive(sessionId, userId)
                .map(session -> new SessionState(
                        session.getId(),
                        session.getUserId(),
                        // Read fresh rather than cached: a step-up window that appeared valid for 30
                        // seconds after it lapsed would defeat the point of step-up.
                        session.getLastStepUpAt()));
    }
}
