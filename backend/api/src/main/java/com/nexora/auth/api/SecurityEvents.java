package com.nexora.auth.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * Credential and session events that the account holder has to be told about.
 *
 * <h2>Why this file exists</h2>
 * {@code NotificationCategory.SECURITY_ALERT} was catalogued, exempted from every preference and every
 * per-pair budget, given a dedicated tab in the client, and <b>produced by nothing</b>. The security tab was
 * real and permanently empty. That is the worst shape for a control of this kind: the absence is indistinguishable
 * from "nothing has happened to your account", which is precisely the reassurance it must not give for free.
 *
 * <p>The alert is the detection mechanism for account takeover. Every step an attacker with a stolen password
 * takes — changing the password, enrolling their own second factor, moving the recovery address, signing in from
 * a device the owner has never used — is silent to the owner unless something tells them. Nexora cannot prevent
 * the first step; it can make sure the owner learns about it while the other steps are still recoverable.
 *
 * <h2>The payloads carry no secrets and no free text</h2>
 * No addresses, no device names, no IP addresses, no tokens. A notification row outlives the session it
 * describes, is readable by anything holding the recipient's session, and is included in a data export. What a
 * consumer gets is a {@link Kind} and, where it genuinely helps the reader judge whether it was them, a coarse
 * count. The client renders the sentence from the kind, localised, out of the copy catalogue — which is also why
 * a kind is an enum and not a message.
 *
 * <h2>Why events rather than a direct call</h2>
 * {@code auth} does not depend on {@code notifications} and must not: a notification failure cannot be allowed
 * to fail a password change, and a password change is exactly the operation that must not have extra ways to
 * fail. Publishing to the outbox inside the same transaction means the alert is durable the moment the
 * credential change is durable, and is delivered by the drain worker afterwards. Neither can exist without the
 * other, and neither blocks the other.
 *
 * <h2>Recipient is the subject, and there is no actor</h2>
 * Every event here is addressed to the account it happened to, and {@link #actorId()} returns the same id. The
 * notification is created through {@code Notify.system}, which carries a null actor, because naming an actor
 * would be a lie in the case that matters: if somebody else changed the password, we do not know who they are,
 * and if the owner changed it themselves the actor adds nothing. A null actor also bypasses the self-check that
 * would otherwise drop a notification whose subject is its recipient.
 */
public final class SecurityEvents {

    private SecurityEvents() {
    }

    /**
     * What happened, from the account holder's point of view.
     *
     * <p>Named for what the reader needs to recognise rather than for the internal operation. The client maps
     * each to one localised sentence and, for the reversible ones, a route to the control that undoes it.
     */
    public enum Kind {

        /** The password was changed by somebody holding a live session and the old password. */
        PASSWORD_CHANGED,

        /**
         * The password was reset through the emailed link.
         *
         * <p>Distinct from {@link #PASSWORD_CHANGED} deliberately: a reset does not require knowing the old
         * password, so it is the step an attacker who has taken the mailbox uses. Collapsing the two would
         * discard the more alarming half.
         */
        PASSWORD_RESET,

        /** A sign-in from a device fingerprint this account has not been seen on before. */
        NEW_DEVICE_SIGN_IN,

        /** A second factor was added — TOTP or a passkey. */
        SECOND_FACTOR_ADDED,

        /**
         * A second factor was removed.
         *
         * <p>More important than adding one. Removing the owner's factor is how an attacker who has the
         * password locks the owner out, and it is the event most worth interrupting somebody's day for.
         */
        SECOND_FACTOR_REMOVED,

        /** Recovery codes were regenerated, which invalidates every code the owner had written down. */
        RECOVERY_CODES_REGENERATED,

        /** The primary email address was changed. The alert also goes to the address being left behind. */
        PRIMARY_EMAIL_CHANGED,

        /**
         * A phone number was added, replaced or removed. One kind for all three: each changes who can sign in with a
         * text message, which is the fact the reader has to judge. The count is the sessions ended, when any were.
         */
        PHONE_NUMBER_CHANGED,

        /** A Google or Apple account was connected or disconnected: a way to sign in was added or removed. */
        CONNECTED_ACCOUNT_CHANGED,

        /** Sessions other than the caller's were signed out. */
        OTHER_SESSIONS_SIGNED_OUT,
        /**
         * The account's handle (username) was changed. How other people find and trust the account, and one of the
         * first things a hijacker changes, so its owner is told.
         */
        HANDLE_CHANGED
    }

    /**
     * A security-relevant change to an account's credentials or sessions.
     *
     * <p>One record with a {@link Kind} rather than eight records, which is the opposite of the choice
     * {@code GraphEvents} makes, and the reason is the consumer. There is exactly one consumer and it does the
     * same thing for every kind: write a {@code SECURITY_ALERT} addressed to the subject. Eight types would be
     * eight registrations and eight identical handler branches, and — worse — a ninth kind added later would be
     * silently unhandled rather than obviously unrendered. Here an unknown kind still produces the alert, and
     * only the sentence is missing.
     *
     * <p>That tradeoff is only acceptable because the consumer does not <em>branch</em> on the kind. The moment
     * one does, this should split.
     *
     * @param subjectUserId the account this happened to, and the recipient of the alert
     * @param kind          what happened
     * @param affectedCount a coarse count where one is meaningful — sessions ended, factors removed — and
     *                      {@code 0} otherwise. Never an identifier, never a name
     */
    public record AccountSecurityChanged(
            UUID eventId,
            UUID subjectUserId,
            Kind kind,
            int affectedCount,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "auth.AccountSecurityChanged";

        public static AccountSecurityChanged of(UUID subjectUserId, Kind kind, Instant occurredAt) {
            return new AccountSecurityChanged(null, subjectUserId, kind, 0, occurredAt);
        }

        public static AccountSecurityChanged of(UUID subjectUserId, Kind kind, int affectedCount,
                                                Instant occurredAt) {
            return new AccountSecurityChanged(null, subjectUserId, kind,
                    Math.max(affectedCount, 0), occurredAt);
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return subjectUserId;
        }

        @Override
        public String aggregateType() {
            return "account-security";
        }

        /**
         * The subject.
         *
         * <p>Not "who performed the change", which is the usual meaning of an actor and which this deliberately
         * does not claim to know. The whole premise of a security alert is that the person who did it may not be
         * the person being told, and there is no honest way to name them: a session id identifies a session, not
         * a human. Per-aggregate ordering groups an account's security events together, which is what a reader
         * looking at a takeover needs.
         */
        @Override
        public UUID actorId() {
            return subjectUserId;
        }
    }
}
