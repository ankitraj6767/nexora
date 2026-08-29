package com.nexora.auth.infrastructure;

import com.nexora.admin.api.AdminSessionAccess;
import com.nexora.auth.domain.TokenIssuer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

/**
 * {@code auth}'s implementation of {@link AdminSessionAccess}.
 *
 * <p>An adapter, for the same reason {@link AccountSecurityAdapter} is one: the only thing that crosses
 * the module boundary is the three operations {@code admin} needs, and {@code SessionRepository} and
 * {@code TokenIssuer} stay inside {@code auth}.
 *
 * <h2>Why revocation goes through {@link TokenIssuer} and not the repository</h2>
 * {@code SessionRepository.revokeById} would mark the session row revoked and leave two things behind:
 * the refresh-token lineage, which could mint a fresh access token, and the absence of a Redis
 * revocation entry, which is what makes the existing access token stop working before it expires. So the
 * repository call alone produces a session that looks ended on the "your devices" screen and keeps
 * working for up to fifteen minutes — the exact failure an account-takeover response cannot have.
 */
@Service
public class AdminSessionAccessAdapter implements AdminSessionAccess {

    private static final Logger log = LoggerFactory.getLogger(AdminSessionAccessAdapter.class);

    private final SessionRepository sessions;
    private final TokenIssuer tokenIssuer;

    public AdminSessionAccessAdapter(SessionRepository sessions, TokenIssuer tokenIssuer) {
        this.sessions = sessions;
        this.tokenIssuer = tokenIssuer;
    }

    @Override
    @Transactional(readOnly = true)
    public List<AdminSession> sessionsOf(UUID userId) {
        return sessions.findLiveByUserId(userId).stream()
                .map(session -> new AdminSession(
                        session.getId(),
                        session.getPlatform(),
                        session.getAppVersion(),
                        session.getApproximateCity(),
                        session.getCreatedAt(),
                        session.getLastSeenAt(),
                        // A copy, and not the array. getAuthMethods already clones, but this is the
                        // boundary a different module reads across and an immutable list is the right
                        // thing to hand it.
                        List.of(session.getAuthMethods())))
                .toList();
    }

    @Override
    @Transactional
    public boolean revokeSession(UUID userId, UUID sessionId, String reason) {
        // findLive requires BOTH ids, which is what makes another account's session id indistinguishable
        // from a nonexistent one. The port documents that the three outcomes are not distinguished; this
        // is where that is true rather than merely intended.
        boolean live = sessions.findLive(sessionId, userId).isPresent();
        if (!live) {
            log.info("Administrative session revocation found nothing for {} on account {}",
                    sessionId, userId);
            return false;
        }

        tokenIssuer.revokeSession(sessionId, userId, reason);
        log.warn("Session {} on account {} ended administratively ({})", sessionId, userId, reason);
        return true;
    }

    @Override
    @Transactional
    public int revokeAllSessions(UUID userId, String reason) {
        // Null "except": every session, including one the target is holding right now. That is the point
        // — this is called when the working assumption is that one of them is not theirs.
        int ended = tokenIssuer.revokeAllSessions(userId, null, reason);
        log.warn("All {} session(s) on account {} ended administratively ({})", ended, userId, reason);
        return ended;
    }
}
