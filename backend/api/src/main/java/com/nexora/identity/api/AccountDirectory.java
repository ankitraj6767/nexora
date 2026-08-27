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
     * Marks the account's primary email verified and moves the account to {@code ACTIVE}.
     *
     * <p>One method rather than two because the two must not diverge: an account that is
     * {@code ACTIVE} with no verified contact point has no recovery path, and a verified contact on a
     * {@code PENDING_VERIFICATION} account is a user who did everything right and still cannot post.
     */
    void completeEmailVerification(UUID userId, String rawEmailAddress);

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
    record Account(
            UUID userId,
            String handle,
            String displayName,
            NexoraPrincipal.AccountState state,
            NexoraPrincipal.AgeBand ageBand,
            String locale,
            String timezone,
            String region,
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
