package com.nexora.identity.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * The {@code identity} module's public surface for account creation and lookup.
 *
 * <p>Everything another module is allowed to know about an account passes through here. In particular
 * {@code auth} never touches {@code identity_user}, {@code identity_email} or
 * {@code identity_user_role} directly — those tables are owned by {@code identity}
 * ({@code MODULE_BOUNDARIES.md} rule 1), and going around this interface would make the ownership
 * boundary decorative.
 *
 * <h2>Why an interface rather than a service class</h2>
 * So that the contract is readable in one file, and so the {@code ModuleDependencyArchTest} rule
 * ("a module may reference another module's {@code api} package and nothing else") has something
 * concrete to check against.
 */
public interface AccountDirectory {

    /**
     * Creates an account in {@code PENDING_VERIFICATION} with its primary email and the default
     * {@code USER} role.
     *
     * <p>Idempotent only in the sense that it refuses duplicates: a handle collision throws
     * {@code HANDLE_TAKEN}, and a folded-email collision with an already-verified address returns
     * {@link ProvisionOutcome#DUPLICATE_CONTACT} <em>without</em> creating anything. The caller is
     * expected to return an identical response in both the created and duplicate cases so the API does
     * not become an account-existence oracle ({@code THREAT_MODEL.md} T-16).
     *
     * @throws com.nexora.platform.error.NexoraException {@code HANDLE_TAKEN}, {@code HANDLE_RESERVED},
     *         {@code VALIDATION_FAILED} or {@code AGE_REQUIREMENT_NOT_MET}
     */
    ProvisionResult provision(ProvisionCommand command);

    /** Verified-email lookup. The login path. Never matches an unverified row. */
    Optional<Account> findByVerifiedEmail(String rawEmailAddress);

    Optional<Account> findByHandle(String handle);

    Optional<Account> findById(UUID userId);

    /** Batch hydration for list surfaces. One query, whatever the page size. */
    List<Account> findAllById(java.util.Collection<UUID> userIds);

    /**
     * A page of accounts ordered by id, for background jobs that must walk every account.
     *
     * <p>Keyset rather than offset. This is used by loops that traverse the whole table repeatedly, and with
     * an offset the final page costs the most — which means the job gets slower exactly as the table grows,
     * and the slowdown lands on the accounts that were registered most recently.
     *
     * <p>Ids are UUIDv7, so id order is registration order. That is a useful property here rather than an
     * accident: a newly created account is reached on the pass after it appears, not on the pass after every
     * older account has been revisited.
     *
     * @param afterId exclusive lower bound, or null to start from the beginning
     */
    List<Account> pageByIdAfter(UUID afterId, int limit);

    /**
     * Marks the account's primary email verified and moves the account to {@code ACTIVE}.
     *
     * <p>One method rather than two because the two must not diverge: an account that is
     * {@code ACTIVE} with no verified contact point has no recovery path, and a verified contact on a
     * {@code PENDING_VERIFICATION} account is a user who did everything right and still cannot post.
     */
    void completeEmailVerification(UUID userId, String rawEmailAddress);

    /**
     * Moves an account to a new state.
     *
     * <p>{@code identity} owns {@code identity_user.state}, so no other module may write it. The interface is
     * here rather than as a port declared by the caller because the state machine belongs to the module that
     * owns the column: a caller-declared port would let each caller carry its own idea of which transitions
     * are legal, and the illegal one would be the one nobody wrote down.
     *
     * <p>Invalidates the principal cache. Without that the account would keep the abilities of its old state
     * for up to the cache TTL, which for a deactivation is 30 seconds in which a "deactivated" account can
     * still post.
     *
     * <p>Idempotent: moving to the state the account is already in does nothing and is not an error. Callers
     * are expressing an intent, not a delta.
     *
     * @param reason a short machine-ish reason, recorded in the log line. Not stored: a state-change history
     *               is a real feature that needs its own table and retention, and a 500-character column
     *               holding the most recent reason would be a history that silently loses every earlier one
     * @throws com.nexora.platform.error.NexoraException {@code USER_NOT_FOUND}, or {@code CONFLICT} when the
     *         transition is not legal for the account's current state
     */
    void transitionState(UUID userId, NexoraPrincipal.AccountState newState, String reason,
                         java.time.Instant now);

    /**
     * The account holding an <em>unverified</em> row for this address, if any.
     *
     * <p>Needed so a verification resend can attach the new challenge to the right account. Deliberately
     * separate from {@link #findByVerifiedEmail}: mixing the two would let an unverified duplicate
     * resolve to somebody else's account.
     */
    Optional<UUID> pendingAccountIdForEmail(String rawEmailAddress);

    /** Handle availability, including the reserved list and the confusable-skeleton check. */
    HandleAvailability checkHandle(String handle);

    /**
     * Whether the folded form of this address already belongs to a verified account.
     *
     * <p>Used by {@code auth} to decide which email to send — the welcome-and-verify one, or the
     * "someone tried to sign up with your address" one. The API response is identical either way.
     */
    boolean isEmailTakenByVerifiedAccount(String rawEmailAddress);

    /** The account's primary email address. Case-bound and audited at every call site that shows it. */
    Optional<String> primaryEmailAddress(UUID userId);

    // ------------------------------------------------------------------ types

    /**
     * @param handle             desired handle, already lower-cased by the caller
     * @param displayName        Unicode, as typed
     * @param emailAddress       raw address, as typed
     * @param birthDate          required; under-13 is refused
     * @param region             {@code EU_UK} | {@code IN} | {@code US_STATE} | {@code ROW}
     * @param ipAddress          for the signup-attempt record and clustering
     * @param deviceIdHash       hashed client device id, may be null
     * @param clientFingerprint  coarse client fingerprint, may be null
     */
    record ProvisionCommand(
            String handle,
            String displayName,
            String emailAddress,
            LocalDate birthDate,
            String region,
            String locale,
            String timezone,
            String ipAddress,
            byte[] deviceIdHash,
            String clientFingerprint
    ) {
    }

    enum ProvisionOutcome {
        CREATED,
        /** The address already belongs to a verified account. Nothing was created. */
        DUPLICATE_CONTACT
    }

    /**
     * @param outcome  what happened
     * @param userId   null when {@code DUPLICATE_CONTACT}
     * @param emailId  null when {@code DUPLICATE_CONTACT}
     */
    record ProvisionResult(ProvisionOutcome outcome, UUID userId, UUID emailId, String handle) {

        public static ProvisionResult created(UUID userId, UUID emailId, String handle) {
            return new ProvisionResult(ProvisionOutcome.CREATED, userId, emailId, handle);
        }

        public static ProvisionResult duplicateContact() {
            return new ProvisionResult(ProvisionOutcome.DUPLICATE_CONTACT, null, null, null);
        }

        public boolean wasCreated() {
            return outcome == ProvisionOutcome.CREATED;
        }
    }

    /**
     * The account facts other modules may see.
     *
     * <p>No birth date, no email, no contact hash. A module that needs one of those asks for it
     * explicitly through a named, audited method rather than receiving it incidentally.
     */
    /**
     * @param region              the {@code PrivacyRegion} name, deciding which defaults apply
     * @param restrictedProcessing whether the account has asked us to stop processing beyond storage.
     *                            Exposed here rather than behind its own lookup because every caller
     *                            that reads {@code ageBand} or {@code region} to make a lawfulness
     *                            decision needs it in the same breath, and a separate method would be
     *                            an extra query on paths that already have the row — which is how a
     *                            check comes to be skipped "just on the hot path"
     */
    record Account(
            UUID userId,
            String handle,
            String displayName,
            NexoraPrincipal.AccountState state,
            NexoraPrincipal.AgeBand ageBand,
            String locale,
            String timezone,
            String region,
            boolean restrictedProcessing,
            boolean staff
    ) {
    }

    /**
     * @param available  whether registration would succeed
     * @param reason     stable machine reason; always {@code TAKEN} for anything unavailable so the
     *                   reserved list is not enumerable
     * @param suggestions alternatives, only when unavailable
     */
    record HandleAvailability(boolean available, String reason, List<String> suggestions) {

        public static HandleAvailability free() {
            return new HandleAvailability(true, null, List.of());
        }

        public static HandleAvailability taken(List<String> suggestions) {
            return new HandleAvailability(false, "TAKEN", suggestions);
        }

        public static HandleAvailability invalid() {
            return new HandleAvailability(false, "INVALID", List.of());
        }
    }
}
