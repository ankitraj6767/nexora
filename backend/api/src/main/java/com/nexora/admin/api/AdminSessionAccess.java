package com.nexora.admin.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Reading and ending <em>another</em> account's sessions.
 *
 * <h2>Why this is a port declared by {@code admin} rather than a method on {@code auth}</h2>
 * {@code auth} owns {@code auth_session} and everything about it is scoped to the caller's own account —
 * {@code SessionService.listOwn}, {@code revokeOwn}, {@code revokeAllOthers}. That scoping is the
 * security property of the whole class, and widening it with an "…or any, if you have the permission"
 * parameter would put the authorization decision inside the module that has no business making it.
 *
 * <p>So the capability is declared here, where the permission that gates it lives
 * ({@code security:session:read:any} and {@code security:session:revoke:any}), and {@code auth}
 * implements it. The inversion follows {@code users.api.AccountSecurity}, which already does this for
 * the deletion saga.
 *
 * <h2>What this is for</h2>
 * Account-takeover response. When a report says "somebody else is in my account", the useful action is
 * to see the live sessions and end the ones the owner does not recognise. That is a support action with
 * a real deadline, and requiring the owner to perform it themselves assumes they still have access.
 *
 * <p>Deliberately narrow: no session <em>creation</em>, and no way to act <em>as</em> another account.
 * Impersonation is a different capability with a different threat model and is not offered here.
 */
public interface AdminSessionAccess {

    /**
     * The account's live sessions.
     *
     * <p>Carries no token material and no full IP — only what a support conversation needs to establish
     * "is this you": the platform, a city, and when it was last seen. A session list that showed the
     * exact address would hand an administrator the user's home location for every device they own,
     * which is not required to answer the question being asked.
     */
    List<AdminSession> sessionsOf(UUID userId);

    /**
     * Ends one session.
     *
     * @return true when a live session with that id belonged to this account and was ended. False when
     *         it did not exist, had already been revoked, or belongs to somebody else — the three are
     *         not distinguished, so a session id cannot be probed for existence across accounts
     */
    boolean revokeSession(UUID userId, UUID sessionId, String reason);

    /**
     * Ends every session on the account.
     *
     * @return how many were ended
     */
    int revokeAllSessions(UUID userId, String reason);

    /**
     * @param authMethods what the session actually authenticated with — {@code pwd}, {@code otp},
     *                    {@code webauthn}. Surfaced because "signed in with only a password" is the
     *                    single most useful signal when judging whether a session is the attacker's
     */
    record AdminSession(
            UUID sessionId,
            String platform,
            String appVersion,
            String approximateCity,
            Instant createdAt,
            Instant lastSeenAt,
            List<String> authMethods
    ) {
    }
}
