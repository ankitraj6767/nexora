package com.nexora.socialgraph.api;

import java.util.Optional;
import java.util.UUID;

/**
 * Invite links, as the rest of the system needs them: the public preview ({@code profiles}), registration and
 * email verification ({@code auth}), and the people suggestions ({@code recommendations}).
 *
 * <p>A token is the credential here and is never logged. Every method treats an unknown, malformed, revoked,
 * expired and used-up token identically, so nothing downstream can turn a response into "this link existed".
 */
public interface Invites {

    /** The account behind a live link, or empty. Says nothing about whether the inviter may be shown. */
    Optional<UUID> inviterFor(String token);

    /**
     * Records that a new account registered through a link.
     *
     * <p>Pending until {@link #completeRegistration}: an account that never verifies its email follows nobody and
     * does not use the link up. Silently does nothing for a token that is not live, so registration answers the
     * same with a bad token as with a good one.
     */
    void recordRegistration(String token, UUID inviteeId);

    /**
     * Completes a pending redemption once the account has verified its email: counts the use, follows the inviter
     * (or asks to, when their account needs approval) and publishes {@link InviteEvents.InviteAccepted}. A no-op
     * when there is nothing pending, or when the link stopped being live in the meantime.
     */
    void completeRegistration(UUID inviteeId);

    /**
     * The inviter, for a recently joined account's people suggestions — only while there is no follow edge either
     * way between them and the inviter has not opted out of being suggested.
     */
    Optional<UUID> inviterToSuggest(UUID inviteeId);
}
