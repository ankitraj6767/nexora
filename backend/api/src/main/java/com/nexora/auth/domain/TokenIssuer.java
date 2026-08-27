package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.RefreshTokenRepository;
import com.nexora.auth.infrastructure.SessionRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.JwtService;
import com.nexora.platform.security.SessionRevocationCheck;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Opens sessions and mints token pairs.
 *
 * <p>The single place a session comes into existence, so that "what does it take to get a token" has one
 * answer. Registration, login, MFA completion and refresh all funnel through here.
 *
 * <h2>Refresh rotation and family revocation</h2>
 * Every refresh consumes the presented token and issues a successor in the same family. Presenting an
 * already-consumed token means the token was either replayed by a thief or raced by a client. We cannot
 * distinguish the two, so anything outside a 10-second leeway is treated as theft and the whole family is
 * revoked ({@code THREAT_MODEL.md} T-03). A false positive costs one sign-in; a false negative costs an
 * account.
 */
@Service
public class TokenIssuer {

    private static final Logger log = LoggerFactory.getLogger(TokenIssuer.class);

    private final SessionRepository sessions;
    private final RefreshTokenRepository refreshTokens;
    private final JwtService jwtService;
    private final SessionRevocationCheck revocationCheck;
    private final AttemptLedger attemptLedger;
    private final Clock clock;
    private final Duration refreshTtl;
    private final Duration reuseLeeway;

    public TokenIssuer(SessionRepository sessions,
                       RefreshTokenRepository refreshTokens,
                       JwtService jwtService,
                       SessionRevocationCheck revocationCheck,
                       AttemptLedger attemptLedger,
                       Clock clock,
                       NexoraProperties properties) {
        this.sessions = sessions;
        this.refreshTokens = refreshTokens;
        this.jwtService = jwtService;
        this.revocationCheck = revocationCheck;
        this.attemptLedger = attemptLedger;
        this.clock = clock;
        this.refreshTtl = properties.jwt().refreshTokenTtl();
        this.reuseLeeway = properties.jwt().refreshReuseLeeway();
    }

    /**
     * Opens a session and issues the first token pair.
     *
     * @param authMethods what was actually used — {@code pwd}, {@code otp}, {@code webauthn},
     *                    {@code oauth}. This becomes the token's {@code amr} claim and is what MFA and
     *                    step-up checks read, so it must describe the event rather than the account's
     *                    capabilities
     */
    @Transactional
    public IssuedSession openSession(UUID userId, Set<String> authMethods, ClientContext client) {
        Instant now = clock.instant();
        UUID sessionId = Uuid7.generate();

        sessions.save(SessionEntity.open(
                sessionId,
                userId,
                client.deviceIdHash(),
                client.platform(),
                client.appVersion(),
                client.ipAddress(),
                client.userAgent(),
                client.approximateCity(),
                authMethods.toArray(new String[0]),
                now));

        String refreshToken = Hashing.randomToken();
        Instant refreshExpiresAt = now.plus(refreshTtl);
        refreshTokens.save(RefreshTokenEntity.firstOfFamily(
                Uuid7.generate(),
                sessionId,
                userId,
                Hashing.sha256(refreshToken),
                client.deviceIdHash(),
                now,
                refreshExpiresAt));

        JwtService.IssuedToken access = jwtService.issueAccessToken(userId, sessionId, authMethods);

        log.info("Opened session {} for user {} with amr={}", sessionId, userId, authMethods);

        return new IssuedSession(sessionId, access.token(), access.expiresAt(),
                access.expiresInSeconds(), refreshToken, refreshExpiresAt);
    }

    /**
     * Rotates a refresh token.
     *
     * @throws NexoraException {@code SESSION_REVOKED} for an unknown, expired, revoked or replayed token,
     *         and for a token presented from a different device. All of them get the same code on
     *         purpose: a client can only do one thing about any of them, and distinguishing them tells an
     *         attacker which of their guesses was closest
     */
    @Transactional
    public IssuedSession rotate(String presentedToken, ClientContext client) {
        Instant now = clock.instant();

        RefreshTokenEntity token = refreshTokens
                .findByTokenHash(Hashing.sha256(presentedToken))
                .orElseThrow(() -> {
                    log.debug("Refresh rejected: no such token");
                    return new NexoraException(ErrorCode.SESSION_REVOKED);
                });

        if (token.getRevokedAt() != null) {
            log.debug("Refresh rejected: token {} was revoked ({})",
                    token.getId(), token.getRevokeReason());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        if (token.getUsedAt() != null) {
            if (token.isWithinReuseLeeway(now, reuseLeeway)) {
                // The benign race: a client fired two refreshes at once. Return the successor rather
                // than punishing a flaky network.
                log.debug("Refresh replay within leeway for family {}; returning the successor",
                        token.getFamilyId());
                return reissueFromSuccessor(token, client, now);
            }
            // Outside the leeway. Treated as theft: end the entire lineage.
            //
            // Committed in a separate transaction. Revoking here and then throwing in the same
            // transaction would roll the revocation back, so the family would stay alive and the
            // control would exist only in the log message. The end-to-end smoke test asserts the
            // successor token is dead afterwards, precisely to catch that.
            attemptLedger.revokeFamilyAndSession(
                    token.getFamilyId(), token.getSessionId(), token.getUserId(), "REUSE_DETECTED");
            log.warn("Refresh token reuse detected for user {} family {}; lineage and session ended",
                    token.getUserId(), token.getFamilyId());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        if (!token.getExpiresAt().isAfter(now)) {
            log.debug("Refresh rejected: token {} expired", token.getId());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        if (!client.matchesDevice(token.getDeviceIdHash())) {
            // A valid token from the wrong device. Revoke the family: either the token was
            // exfiltrated, or a client is behaving in a way we cannot reason about safely.
            attemptLedger.revokeFamily(token.getFamilyId(), "DEVICE_MISMATCH");
            log.warn("Refresh token presented from a different device for user {}; family revoked",
                    token.getUserId());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        SessionEntity session = sessions.findLive(token.getSessionId(), token.getUserId())
                .orElseThrow(() -> {
                    log.debug("Refresh rejected: session {} is no longer live", token.getSessionId());
                    return new NexoraException(ErrorCode.SESSION_REVOKED);
                });

        return issueSuccessor(token, session, client, now);
    }

    /**
     * Revokes one session and its refresh lineage.
     *
     * <p>Order matters: the database row first (authoritative), then the Redis fast path. If Redis fails
     * the session is still dead on the next principal load — slower, not weaker.
     */
    @Transactional
    public void revokeSession(UUID sessionId, UUID userId, String reason) {
        Instant now = clock.instant();
        sessions.findLive(sessionId, userId).ifPresent(session -> {
            session.revoke(reason, now);
            sessions.save(session);
            refreshTokens.revokeBySession(sessionId, reason, now);
            revocationCheck.revoke(sessionId);
        });
    }

    /**
     * Revokes every session for an account, optionally sparing one.
     *
     * <p>Sparing the current session on a password change is deliberate: signing someone out of the
     * device they are holding, immediately after they did the responsible thing, teaches them not to.
     *
     * @return how many sessions were ended
     */
    @Transactional
    public int revokeAllSessions(UUID userId, UUID exceptSessionId, String reason) {
        Instant now = clock.instant();

        // Collect the ids before the bulk update, because afterwards they are no longer "live".
        java.util.List<UUID> affected = sessions.findLiveByUserId(userId).stream()
                .map(SessionEntity::getId)
                .filter(id -> !id.equals(exceptSessionId))
                .toList();

        int count = sessions.revokeAllForUser(userId, exceptSessionId, reason, now);
        refreshTokens.revokeAllForUser(userId, exceptSessionId, reason, now);
        affected.forEach(revocationCheck::revoke);

        log.info("Revoked {} session(s) for user {} (reason={})", count, userId, reason);
        return count;
    }

    // ------------------------------------------------------------------ internals

    private IssuedSession issueSuccessor(RefreshTokenEntity predecessor,
                                        SessionEntity session,
                                        ClientContext client,
                                        Instant now) {
        String newRefreshToken = Hashing.randomToken();
        UUID successorId = Uuid7.generate();
        Instant refreshExpiresAt = now.plus(refreshTtl);

        refreshTokens.save(RefreshTokenEntity.successor(
                successorId, predecessor, Hashing.sha256(newRefreshToken), now, refreshExpiresAt));

        predecessor.markUsed(successorId, now);
        refreshTokens.save(predecessor);

        if (session.touch(now)) {
            sessions.save(session);
        }

        // The amr comes from the session, not from this request: refreshing a token does not
        // re-assert a factor, so an MFA-satisfied session stays satisfied and a password-only one
        // stays password-only.
        Set<String> authMethods = Set.of(session.getAuthMethods());
        JwtService.IssuedToken access =
                jwtService.issueAccessToken(session.getUserId(), session.getId(), authMethods);

        return new IssuedSession(session.getId(), access.token(), access.expiresAt(),
                access.expiresInSeconds(), newRefreshToken, refreshExpiresAt);
    }

    /**
     * Handles the in-leeway replay.
     *
     * <p>The successor's plaintext is gone — only its hash was stored — so a fresh successor is minted
     * and chained onto the same family. The client ends up with a working token, the family stays intact,
     * and no reuse alarm fires.
     */
    private IssuedSession reissueFromSuccessor(RefreshTokenEntity replayed,
                                              ClientContext client,
                                              Instant now) {
        Optional<SessionEntity> session = sessions.findLive(replayed.getSessionId(), replayed.getUserId());
        if (session.isEmpty()) {
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        RefreshTokenEntity successor = replayed.getReplacedBy() == null
                ? replayed
                : refreshTokens.findById(replayed.getReplacedBy()).orElse(replayed);

        if (successor.getUsedAt() != null && !successor.getId().equals(replayed.getId())) {
            // The successor has itself been used. The chain has moved on further than one step,
            // which is no longer a plausible double-submit.
            attemptLedger.revokeFamilyAndSession(replayed.getFamilyId(), replayed.getSessionId(),
                    replayed.getUserId(), "REUSE_DETECTED");
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        return issueSuccessor(successor, session.get(), client, now);
    }
}
