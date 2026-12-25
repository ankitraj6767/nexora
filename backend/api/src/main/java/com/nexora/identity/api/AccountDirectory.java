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

    /**
     * Creates an account whose only contact is a phone number the caller has <em>already proven</em> it controls
     * (a registration code texted to it was redeemed), and activates it in the same step.
     *
     * <p>Runs exactly the handle, age, country/region and signup-clustering rules {@link #provision} runs — one code
     * path, not a copy — and differs only in the contact: no {@code identity_email} row is written, and the number
     * is stored verified and primary, so it is the account's recovery channel. {@code command.emailAddress()} must
     * be null.
     *
     * <p>Returns {@link ProvisionOutcome#DUPLICATE_CONTACT} without creating anything when the number already
     * belongs to a verified account; the attempt is recorded for clustering like an email duplicate.
     */
    ProvisionResult provisionWithVerifiedPhone(ProvisionCommand command, PhoneNumber phone);

    /** Verified-email lookup. The login path. Never matches an unverified row. */
    Optional<Account> findByVerifiedEmail(String rawEmailAddress);

    Optional<Account> findByHandle(String handle);

    Optional<Account> findById(UUID userId);

    /**
     * Locks the account row for a recovery or credential/contact change in the caller's transaction
     * and returns its current state from the primary. Do not use on a read-only request. The scalar
     * state is authoritative even if a preceding lookup loaded a now-stale managed account.
     */
    Optional<NexoraPrincipal.AccountState> lockStateForSecurityChange(UUID userId);

    /**
     * When the account was created. For tenure-based decisions (risk scoring's trust levels) only; deliberately
     * not on {@link Account}, which is rendered to many surfaces that have no business showing account age.
     */
    Optional<java.time.Instant> createdAt(UUID userId);

    /**
     * Changes the account's language and/or timezone. {@code null} leaves that value alone.
     *
     * <p>Country and privacy region are deliberately not changeable here — see
     * {@code UserEntity#changeLocalePreferences}.
     *
     * @throws com.nexora.platform.error.NexoraException {@code VALIDATION_FAILED} for an unknown locale tag or a
     *         timezone that is not an IANA region id
     */
    Account updateLocalePreferences(UUID userId, String locale, String timezone);

    /** Batch hydration for list surfaces. One query, whatever the page size. */
    List<Account> findAllById(java.util.Collection<UUID> userIds);

    /**
     * {@code ACTIVE} accounts whose handle starts with {@code prefix}, shortest handle first.
     *
     * <p>For search's autocomplete when its own index is failing ({@code RUNBOOKS.md} RB-33). Candidates only: no
     * privacy, block or searchability decision is made here, and the caller must gate every row exactly as it gates
     * index hits.
     *
     * @param prefix matched literally — {@code %} and {@code _} are not wildcards — against the lower-cased handle
     * @param limit  at most this many rows
     */
    List<Account> findActiveByHandlePrefix(String prefix, int limit);

    /**
     * Each account's professional kind: {@code BUSINESS}, {@code CREATOR}, or absent for a personal account.
     *
     * <p>Derived from the live {@code CREATOR}/{@code BUSINESS} role grants — the grant that actually unlocks the
     * creator tooling (scheduling, insights) — with {@code identity_user.account_type} as the fallback.
     * {@code BUSINESS} wins when an account holds both, because the two are peers and a business label is the
     * more specific claim. Used by the search index to offer creator search; it is a discovery fact, not an
     * authorization input.
     *
     * @return kinds keyed by user id; personal accounts and unknown ids are absent. Two queries, whatever the
     *         batch size
     */
    java.util.Map<UUID, String> professionalKinds(java.util.Collection<UUID> userIds);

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
     * Handle availability for an existing account considering a change — the same rules as {@link #checkHandle},
     * except that a handle whose only collision is this account itself (its own confusable skeleton, or a handle it
     * released during the hold) is available to it. The account's current handle reports reason {@code CURRENT}.
     */
    HandleAvailability checkHandleFor(UUID userId, String handle);

    /**
     * Changes an account's handle.
     *
     * <p>Validated exactly as registration validates one — format, the reserved list, exact and confusable
     * collisions — plus two rules that only a change needs: a cooldown between changes, and a hold on recently
     * released handles ({@link HandlePolicy}). Records {@code identity_handle_history} and invalidates the cached
     * principal in the same transaction.
     *
     * @throws com.nexora.platform.error.NexoraException {@code VALIDATION_FAILED} (format, or unchanged),
     *         {@code HANDLE_RESERVED}, {@code HANDLE_TAKEN}, or {@code CONTACT_CHANGE_TOO_SOON} with
     *         {@code retryAfterSeconds} inside the cooldown
     */
    HandleChange changeHandle(UUID userId, String newHandle, java.time.Instant now);

    /** When this account may next change its handle; empty when it may now. */
    Optional<java.time.Instant> nextHandleChangeAt(UUID userId, java.time.Instant now);

    /**
     * Changes an account's display name.
     *
     * <p>Stripped, non-blank, at most {@code limits.display-name-max-chars} code points, and free of invisible or
     * text-reordering characters — see {@code DisplayNames}. Setting the current name again is a no-op, not an
     * error: a profile form resubmits every field. Invalidates the cached principal in the same transaction, as
     * every mutation here does.
     *
     * <p>No event is raised. People-search picks the new name up on its reconciliation pass
     * ({@code SearchReconciliationWorker}), the same way it picks up a bio change; list surfaces read the name
     * live through {@link #findAllById}, so nothing else holds a copy to go stale.
     *
     * @throws com.nexora.platform.error.NexoraException {@code USER_NOT_FOUND}, or {@code VALIDATION_FAILED} on
     *         field {@code displayName} ({@code BLANK}, {@code TOO_LONG}, {@code INVALID_CHARACTERS})
     */
    Account changeDisplayName(UUID userId, String displayName);

    /**
     * @param nextChangeAt when another change becomes possible
     */
    record HandleChange(Account account, String previousHandle, java.time.Instant nextChangeAt) {
    }

    /**
     * Whether the folded form of this address already belongs to a verified account.
     *
     * <p>Used by {@code auth} to decide which email to send — the welcome-and-verify one, or the
     * "someone tried to sign up with your address" one. The API response is identical either way.
     */
    boolean isEmailTakenByVerifiedAccount(String rawEmailAddress);

    /** The account's primary email address. Case-bound and audited at every call site that shows it. */
    Optional<String> primaryEmailAddress(UUID userId);

    // ------------------------------------------------------------------ contact change

    /**
     * When this account last completed a change of its primary address on this channel.
     *
     * <p>The cooling period's only input. Read from {@code identity_contact_change} rather than from
     * {@code identity_email.created_at}, which cannot answer it: the change flow deletes the old row, so the
     * surviving row's {@code created_at} is the date of the <em>current</em> address and says nothing about
     * how many times it has moved.
     *
     * @return empty when the account has never changed this contact, which is the common case
     */
    Optional<java.time.Instant> lastCompletedContactChange(UUID userId, String channel);

    /**
     * Whether this address folds onto the account's current primary one.
     *
     * <p>On the port rather than left to the caller, because the folding rule is {@code identity}'s: lower-case
     * everything, and strip dots and {@code +tag} suffixes on Gmail-family domains only. A caller comparing
     * addresses itself needs a copy of that rule, and a copy will drift — at which point
     * {@code Priya+news@gmail.com} reads as a different mailbox from {@code priya@gmail.com} and a cosmetic
     * "change" is accepted, consuming the cooling period without changing anything.
     *
     * @return false when the account has no primary address at all, which the caller should already have
     *         refused for a better reason
     */
    boolean isCurrentPrimaryEmail(UUID userId, String rawEmailAddress);

    /**
     * Records that a change was requested, before any code is sent.
     *
     * <p>Written first, deliberately. An attempt that is never confirmed is a security signal about the
     * account — somebody tried to move its address — and recording it only on success would discard exactly
     * the attempts worth investigating.
     *
     * @param newRawAddress the destination. Stored as a peppered hash, never as plaintext
     * @return the id of the record, which {@link #completePrimaryEmailChange} closes
     */
    UUID recordContactChangeRequest(UUID userId, String channel, String newRawAddress,
                                    java.time.Instant now);

    /**
     * Replaces the account's primary email with one whose ownership has just been proven.
     *
     * <p>In one transaction: insert the new row already verified and primary, demote and remove the old one,
     * and close the change record. The ordering is load-bearing and is documented on
     * {@code identity_email_verified_unique} in {@code V1024} — the new verified row goes in <b>before</b> the
     * old one comes out, so a crash in between leaves the account with two verified addresses (harmless,
     * reconcilable) rather than none (unreachable, unrecoverable).
     *
     * <p>Lives on this port rather than in {@code auth} because {@code identity} owns {@code identity_email}
     * and {@code identity_contact_change}. {@code auth} owns proving the code; it does not own the address.
     *
     * @param changeId the record returned by {@link #recordContactChangeRequest}
     * @throws com.nexora.platform.error.NexoraException {@code CONTACT_NOT_ACCEPTED} when the address became
     *         unavailable between the code being sent and being confirmed, which is a real race: two accounts
     *         can both request a change to the same free address
     * @return the address that was replaced, so the caller can tell its owner it happened
     */
    String completePrimaryEmailChange(UUID userId, UUID changeId, String newRawAddress,
                                      java.time.Instant now);

    // ------------------------------------------------------------------ phone

    /** Verified-phone lookup. The phone sign-in path. Never matches an unverified row. */
    Optional<Account> findByVerifiedPhone(PhoneNumber phone);

    /** The account's verified phone number, if it has one. Shown only to the account itself. */
    Optional<PhoneNumber> verifiedPhone(UUID userId);

    /**
     * Whether the account holds a verified email address. A yes/no only — never the address — for the account's
     * own readiness checks ({@code GET /creators/me/monetization-readiness}). Not the same as {@code state ==
     * ACTIVE}: a phone-first account is active with no email at all.
     */
    boolean hasVerifiedEmail(UUID userId);

    /** Whether any account has verified this number. The caller decides whether the account is its own. */
    boolean isPhoneTakenByVerifiedAccount(PhoneNumber phone);

    /**
     * Makes {@code phone} the account's verified number, replacing any previous one.
     *
     * <p>Same ordering as {@link #completePrimaryEmailChange}: the new verified row goes in and is flushed against
     * the partial unique index before the old one is removed.
     *
     * @param changeId the {@code identity_contact_change} record when this replaces an existing number, closed here;
     *                 null for a first number, which is a verification rather than a change
     * @return the number that was replaced, if any
     * @throws com.nexora.platform.error.NexoraException {@code CONTACT_NOT_ACCEPTED} when another account verified
     *         the number between the code being sent and being confirmed
     */
    Optional<PhoneNumber> replaceVerifiedPhone(UUID userId, UUID changeId, PhoneNumber phone, java.time.Instant now);

    /** Removes the account's number. @return what was removed, or empty when there was none */
    Optional<PhoneNumber> removePhone(UUID userId);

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
            /**
             * ISO-3166 alpha-2, optional.
             *
             * <p>When present it <b>overrides</b> {@code region}, because a country is the more specific fact and
             * a self-declared region with no cross-check is an opt-out from the strictest defaults — an account in
             * Germany declaring {@code ROW} would receive legitimate-interest analytics defaults instead of GDPR
             * opt-in ones. See {@code CountryRegions}.
             *
             * <p>Optional rather than required so the field is additive: existing mobile and web clients keep
             * working, and an account that supplies nothing behaves exactly as before.
             */
            String countryCode,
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
            /**
             * ISO-3166 alpha-2, or null when the account never supplied one.
             *
             * <p>Distinct from {@link #region}, which is one of four privacy profiles. A country is the more
             * specific fact and the region is derived from it when both are known — see
             * {@code CountryRegions}.
             *
             * <p>Frequently null, and callers must handle that rather than defaulting. It gates two things:
             * a geo restriction on content ({@code ContentSafety.Label.withheldIn}) and country-targeted
             * feature flags. The first errs towards withholding when this is null; the second simply does
             * not match. Both were entirely inert until this column started being written.
             */
            String countryCode,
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
