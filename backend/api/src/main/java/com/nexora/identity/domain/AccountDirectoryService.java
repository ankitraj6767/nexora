package com.nexora.identity.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.infrastructure.EmailRepository;
import com.nexora.identity.infrastructure.ReservedHandleRepository;
import com.nexora.identity.infrastructure.SignupAttemptRepository;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.identity.infrastructure.UserRoleRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.PrincipalLoader;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.PersistenceContext;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * The {@code identity} module's implementation of {@link AccountDirectory}.
 *
 * <p>Owns every write to {@code identity_user}, {@code identity_email} and {@code identity_user_role}.
 */
@Service
@org.springframework.boot.context.properties.EnableConfigurationProperties(com.nexora.identity.api.HandlePolicy.class)
public class AccountDirectoryService implements AccountDirectory {

    private static final Logger log = LoggerFactory.getLogger(AccountDirectoryService.class);

    /** The minimum age. Enforced here rather than in a controller so no path can bypass it. */
    private static final int MINIMUM_AGE_YEARS = 13;

    private static final Set<String> VALID_REGIONS = Set.of("EU_UK", "IN", "US_STATE", "ROW");

    private final UserRepository users;
    @PersistenceContext
    private EntityManager entityManager;
    private final EmailRepository emails;
    private final UserRoleRepository roles;
    private final ReservedHandleRepository reservedHandles;
    private final SignupAttemptRepository signupAttempts;
    private final com.nexora.identity.infrastructure.ContactChangeRepository contactChanges;
    private final com.nexora.identity.infrastructure.PhoneRepository phones;
    private final PrincipalLoader principalLoader;
    private final Clock clock;
    private final String contactPepper;

    /** Handle changes and the release hold. */
    private final com.nexora.identity.infrastructure.HandleHistoryStore handleHistory;
    private final com.nexora.identity.api.HandlePolicy handlePolicy;
    private final SignupClusterDetector signupClusters;

    /**
     * The display-name ceiling as {@code /meta/config} publishes it, runtime overrides included. A provider, with
     * the bound configuration as the fallback, so identity does not require the runtime-settings machinery to be
     * present to validate a name.
     */
    private final org.springframework.beans.factory.ObjectProvider<
            com.nexora.platform.config.EffectiveLimits> effectiveLimits;
    private final NexoraProperties.Limits baseLimits;
    /** Account lifecycle events (IdentityEvents), through the outbox in the same transaction as the change. */
    private final com.nexora.platform.event.DomainEventPublisher events;
    /**
     * The profile hot cache's store, for the keys this module's writes make stale: {@code prof:<userId>} (handle,
     * display name, state) and {@code handle:<handle>}. Evicted directly rather than through {@code profiles}, which
     * identity may not depend on; the key shapes are {@code CacheNamespace}'s contract. Null only for the legacy
     * constructor, where nothing is evicted.
     */
    private final com.nexora.platform.cache.CachePort cache;

    public AccountDirectoryService(UserRepository users,
                                   EmailRepository emails,
                                   UserRoleRepository roles,
                                   ReservedHandleRepository reservedHandles,
                                   SignupAttemptRepository signupAttempts,
                                   com.nexora.identity.infrastructure.ContactChangeRepository contactChanges,
                                   com.nexora.identity.infrastructure.PhoneRepository phones,
                                   PrincipalLoader principalLoader,
                                   Clock clock,
                                   NexoraProperties properties,
                                   com.nexora.identity.infrastructure.HandleHistoryStore handleHistory,
                                   com.nexora.identity.api.HandlePolicy handlePolicy,
                                   SignupClusterDetector signupClusters,
                                   org.springframework.beans.factory.ObjectProvider<
                                           com.nexora.platform.config.EffectiveLimits> effectiveLimits,
                                   com.nexora.platform.event.DomainEventPublisher events) {
        this(users, emails, roles, reservedHandles, signupAttempts, contactChanges, phones, principalLoader, clock,
                properties, handleHistory, handlePolicy, signupClusters, effectiveLimits, events, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public AccountDirectoryService(UserRepository users,
                                   EmailRepository emails,
                                   UserRoleRepository roles,
                                   ReservedHandleRepository reservedHandles,
                                   SignupAttemptRepository signupAttempts,
                                   com.nexora.identity.infrastructure.ContactChangeRepository contactChanges,
                                   com.nexora.identity.infrastructure.PhoneRepository phones,
                                   PrincipalLoader principalLoader,
                                   Clock clock,
                                   NexoraProperties properties,
                                   com.nexora.identity.infrastructure.HandleHistoryStore handleHistory,
                                   com.nexora.identity.api.HandlePolicy handlePolicy,
                                   SignupClusterDetector signupClusters,
                                   org.springframework.beans.factory.ObjectProvider<
                                           com.nexora.platform.config.EffectiveLimits> effectiveLimits,
                                   com.nexora.platform.event.DomainEventPublisher events,
                                   com.nexora.platform.cache.CachePort cache) {
        this.cache = cache;
        this.events = events;
        this.effectiveLimits = effectiveLimits;
        this.baseLimits = properties.limits();
        this.signupClusters = signupClusters;
        this.handleHistory = handleHistory;
        this.handlePolicy = handlePolicy;
        this.users = users;
        this.emails = emails;
        this.roles = roles;
        this.reservedHandles = reservedHandles;
        this.signupAttempts = signupAttempts;
        this.contactChanges = contactChanges;
        this.phones = phones;
        this.principalLoader = principalLoader;
        this.clock = clock;
        this.contactPepper = properties.secrets().contactLookupPepper().reveal();
    }

    // ------------------------------------------------------------------ provisioning

    @Override
    @Transactional
    public ProvisionResult provision(ProvisionCommand command) {
        Instant now = clock.instant();
        String emailDomain = EmailEntity.domainOf(command.emailAddress());
        Admitted admitted = admit(command, now);
        String handle = admitted.handle();

        String normalisedEmail = EmailEntity.normalise(command.emailAddress());
        if (normalisedEmail == null || normalisedEmail.indexOf('@') <= 0) {
            throw NexoraException.validation("email", "INVALID_EMAIL",
                    "Enter an email address we can reach you at.");
        }

        // An address that already belongs to a verified account: create nothing, record the
        // attempt, and let the caller return the same response it would for a success. Refusing
        // here with a distinct error would turn signup into an account-existence oracle
        // (THREAT_MODEL.md T-16).
        if (emails.findVerifiedByNormalized(normalisedEmail).isPresent()) {
            signupAttempts.save(SignupAttemptEntity.refused(
                    Uuid7.generate(), SignupAttemptEntity.Method.EMAIL, command.ipAddress(),
                    command.deviceIdHash(), emailDomain, command.clientFingerprint(),
                    SignupAttemptEntity.Outcome.DUPLICATE, "EMAIL_ALREADY_VERIFIED", now));
            signupClusters.observe(null, command.ipAddress(), command.deviceIdHash(), command.clientFingerprint());
            log.debug("Signup suppressed: the address already belongs to a verified account");
            return ProvisionResult.duplicateContact();
        }

        UserEntity user = insertUser(command, admitted, now);
        UUID userId = user.getId();

        UUID emailId = Uuid7.generate();
        emails.save(new EmailEntity(
                emailId,
                userId,
                command.emailAddress().strip(),
                normalisedEmail,
                Hashing.hmacSha256(contactPepper, normalisedEmail),
                true,
                now));

        finishProvisioning(userId, SignupAttemptEntity.Method.EMAIL, command, emailDomain, now);
        events.publish(new com.nexora.identity.api.IdentityEvents.UserRegistered(Uuid7.generate(), userId, "EMAIL",
                user.getAgeBand(), user.getRegion(), user.getState(), now));

        log.info("Provisioned account {} with handle {}", userId, handle);
        return ProvisionResult.created(userId, emailId, handle);
    }

    /**
     * Phone-first registration. The number was proven by the caller before this runs, so the account is created
     * {@code ACTIVE} with the number verified and primary and no email at all.
     *
     * <p>Same admission rules as {@link #provision} through {@link #admit}, same role and signup-attempt writes and the
     * same cluster observation through {@link #finishProvisioning}: the only branch is the contact row.
     */
    @Override
    @Transactional
    public ProvisionResult provisionWithVerifiedPhone(ProvisionCommand command,
                                                      com.nexora.identity.api.PhoneNumber phone) {
        if (command.emailAddress() != null) {
            throw new IllegalArgumentException("A phone-first account is provisioned without an email address");
        }
        Instant now = clock.instant();
        Admitted admitted = admit(command, now);

        if (phones.findVerifiedByNormalized(phone.e164()).isPresent()) {
            // Recorded exactly like an email duplicate, so a burst of sign-ups against taken numbers still feeds
            // the clustering signal.
            signupAttempts.save(SignupAttemptEntity.refused(
                    Uuid7.generate(), SignupAttemptEntity.Method.PHONE, command.ipAddress(),
                    command.deviceIdHash(), null, command.clientFingerprint(),
                    SignupAttemptEntity.Outcome.DUPLICATE, "PHONE_ALREADY_VERIFIED", now));
            signupClusters.observe(null, command.ipAddress(), command.deviceIdHash(), command.clientFingerprint());
            log.debug("Phone signup suppressed: the number already belongs to a verified account");
            return ProvisionResult.duplicateContact();
        }

        UserEntity user = insertUser(command, admitted, now);
        UUID userId = user.getId();

        phones.save(PhoneEntity.verified(Uuid7.generate(), userId, phone.e164(), lookupHashFor(phone), now));
        try {
            phones.flush();
        } catch (DataIntegrityViolationException e) {
            // Verified on another account between the check above and this insert. identity_phone's partial unique
            // index is the authority; the whole transaction, including the user row, rolls back.
            log.info("Phone signup lost a race on its number; nothing created");
            throw new NexoraException(ErrorCode.CONTACT_NOT_ACCEPTED, "That number isn't available any more.");
        }

        // Verified by construction, so activated here rather than by a later verification step.
        user.activate(now);
        users.save(user);

        finishProvisioning(userId, SignupAttemptEntity.Method.PHONE, command, null, now);
        events.publish(new com.nexora.identity.api.IdentityEvents.UserRegistered(Uuid7.generate(), userId, "PHONE",
                user.getAgeBand(), user.getRegion(), user.getState(), now));
        events.publish(new com.nexora.identity.api.IdentityEvents.UserVerified(Uuid7.generate(), userId, "PHONE",
                now));

        log.info("Provisioned phone-first account {} with handle {}", userId, admitted.handle());
        return ProvisionResult.created(userId, null, admitted.handle());
    }

    /** What {@link #admit} decided: the normalised handle and the resolved country and region. */
    private record Admitted(String handle, String countryCode, String region) {
    }

    /**
     * The admission rules every registration path shares: handle, age, and country-over-region.
     *
     * <p>The country decides the region when it is supplied, because it is the more specific fact and a
     * self-declared region with no cross-check is an opt-out from the strictest defaults: an account in
     * Germany declaring ROW would get legitimate-interest analytics defaults instead of GDPR opt-in ones.
     * Validated after resolution rather than before, so a derived region is checked by the same rule a
     * declared one is and the two cannot diverge.
     */
    private Admitted admit(ProvisionCommand command, Instant now) {
        String handle = HandleNormaliser.normalise(command.handle());
        validateHandleOrThrow(handle);
        validateAgeOrThrow(command.birthDate(), now);

        String countryCode = CountryRegions.normalise(command.countryCode()).orElse(null);
        String region = CountryRegions.resolveRegion(countryCode, command.region());
        validateRegionOrThrow(region);
        return new Admitted(handle, countryCode, region);
    }

    private UserEntity insertUser(ProvisionCommand command, Admitted admitted, Instant now) {
        UserEntity user = UserEntity.register(
                Uuid7.generate(),
                admitted.handle(),
                command.displayName().strip(),
                command.birthDate(),
                admitted.region(),
                admitted.countryCode(),
                command.locale(),
                command.timezone(),
                now);
        try {
            return users.saveAndFlush(user);
        } catch (DataIntegrityViolationException e) {
            // Lost the race on the handle or its skeleton between the check above and the insert.
            // The unique constraint is the real authority; the pre-check exists only to give a
            // better error most of the time.
            log.debug("Handle {} lost a registration race", admitted.handle());
            throw NexoraException.conflict(ErrorCode.HANDLE_TAKEN);
        }
    }

    /** The default role, the signup-attempt record and the clustering observation, for every created account. */
    private void finishProvisioning(UUID userId, SignupAttemptEntity.Method method, ProvisionCommand command,
                                    String emailDomain, Instant now) {
        roles.save(UserRoleEntity.defaultUserRole(Uuid7.generate(), userId, now));

        // Flushed before the detector runs: it may read signup attempts over JDBC, which cannot see an unflushed
        // JPA insert from this transaction.
        signupAttempts.saveAndFlush(SignupAttemptEntity.created(
                Uuid7.generate(), userId, method, command.ipAddress(),
                command.deviceIdHash(), emailDomain, command.clientFingerprint(), now));
        signupClusters.observe(userId, command.ipAddress(), command.deviceIdHash(), command.clientFingerprint());
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<UUID> pendingAccountIdForEmail(String rawEmailAddress) {
        String normalised = EmailEntity.normalise(rawEmailAddress);
        if (normalised == null) {
            return Optional.empty();
        }
        return emails.findByNormalized(normalised).stream()
                .filter(row -> !row.isVerified())
                .map(EmailEntity::getUserId)
                .findFirst();
    }

    @Override
    @Transactional
    public void completeEmailVerification(UUID userId, String rawEmailAddress) {
        Instant now = clock.instant();
        String normalised = EmailEntity.normalise(rawEmailAddress);

        // Verification and current account-state decisions share the owner lock. The outer
        // verification transaction holds it through its remaining registration/session work.
        UserEntity user = lockedCurrentUser(userId);
        if (!user.getState().canAuthenticate()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }

        EmailEntity email = emails.findByUserId(userId).stream()
                .filter(row -> row.getNormalized().equals(normalised))
                .findFirst()
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));

        if (email.isVerified()) {
            throw NexoraException.conflict(ErrorCode.CONTACT_ALREADY_VERIFIED);
        }

        email.markVerified(now);

        try {
            emails.flush();
        } catch (DataIntegrityViolationException e) {
            // The partial unique index on verified addresses fired: somebody else verified the
            // same mailbox first. They own it.
            log.info("Verification refused for email {}: the address is already verified elsewhere",
                    email.getId());
            throw NexoraException.conflict(ErrorCode.CONTACT_ALREADY_VERIFIED);
        }

        NexoraPrincipal.AccountState before = user.getState();
        user.activate(now);
        users.save(user);
        events.publish(new com.nexora.identity.api.IdentityEvents.UserVerified(Uuid7.generate(), userId, "EMAIL",
                now));
        if (before != user.getState()) {
            events.publish(new com.nexora.identity.api.IdentityEvents.UserStateChanged(Uuid7.generate(), userId,
                    before, user.getState(), now));
            // Every UserStateChanged is published here or in transitionState, and both evict the projection.
            evictProfile(userId);
        }

        // The account just moved PENDING_VERIFICATION -> ACTIVE, which changes what it may do.
        // Without this the change would take up to the cache TTL to be visible, and the user
        // would see "verify your email" on the screen immediately after verifying it.
        principalLoader.invalidate(userId);

        log.info("Account {} verified (state {})", userId, user.getState());
    }

    // ------------------------------------------------------------------ contact change

    @Override
    @Transactional(readOnly = true)
    public java.util.Optional<Instant> lastCompletedContactChange(UUID userId, String channel) {
        return java.util.Optional.ofNullable(contactChanges.lastCompletedAt(userId, channel));
    }

    @Override
    @Transactional(readOnly = true)
    public boolean isCurrentPrimaryEmail(UUID userId, String rawEmailAddress) {
        String candidate = EmailEntity.normalise(rawEmailAddress);
        if (candidate == null) {
            return false;
        }
        return emails.findPrimaryByUserId(userId)
                .map(primary -> primary.getNormalized().equals(candidate))
                .orElse(false);
    }

    @Override
    @Transactional
    public UUID recordContactChangeRequest(UUID userId, String channel, String newRawAddress,
                                           Instant now) {
        ContactChangeEntity.Channel kind = ContactChangeEntity.Channel.valueOf(channel);
        ContactChangeEntity record = new ContactChangeEntity(
                Uuid7.generate(),
                userId,
                kind,
                kind == ContactChangeEntity.Channel.PHONE
                        ? lookupHashFor(com.nexora.identity.api.PhoneNumber.parse(newRawAddress, "phone"))
                        : lookupHashFor(newRawAddress),
                now);
        contactChanges.save(record);

        // No address in the log line, here or anywhere below. This path is about somebody's mailbox.
        log.info("Contact change {} requested for account {} on channel {}",
                record.getId(), userId, channel);
        return record.getId();
    }

    /**
     * Swaps the primary address for one whose ownership has just been proven.
     *
     * <p>The ordering is the whole method. Insert the new verified primary row <b>first</b>, flush so the
     * partial unique index gets a chance to refuse it, and only then remove the old row. Reversed, a crash
     * between the two steps would leave an account with no verified address — no sign-in, no password reset, no
     * recovery path, and no way for the user to tell us.
     *
     * <p>The flush is not decoration. Without it the constraint violation would surface at commit, outside this
     * method's try block, and the caller would get a 500 for what is an ordinary race: two accounts may both
     * request a change to the same unused address, and the second one to confirm has to be told the address is
     * no longer available.
     */
    @Override
    @Transactional
    public String completePrimaryEmailChange(UUID userId, UUID changeId, String newRawAddress,
                                             Instant now) {
        ContactChangeEntity record = contactChanges.findById(changeId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (!record.getUserId().equals(userId)) {
            // Somebody else's change record. 404 rather than 403: confirming that a change id exists on
            // another account is itself a disclosure.
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        if (record.isCompleted()) {
            throw NexoraException.conflict(ErrorCode.CONTACT_ALREADY_VERIFIED);
        }

        EmailEntity previous = emails.findPrimaryByUserId(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));

        String normalised = EmailEntity.normalise(newRawAddress);
        if (normalised != null && normalised.equals(previous.getNormalized())) {
            // The same mailbox in different clothing — `Priya+news@gmail.com` folds onto `priya@gmail.com`.
            // Refused rather than performed, because performing it would burn the cooling period on a change
            // that changed nothing.
            throw new NexoraException(ErrorCode.CONTACT_NOT_ACCEPTED,
                    "That's the address you're already using.");
        }

        EmailEntity replacement = new EmailEntity(
                Uuid7.generate(),
                userId,
                newRawAddress.trim(),
                normalised,
                lookupHashFor(newRawAddress),
                true,
                now);
        replacement.markVerified(now);
        emails.save(replacement);

        try {
            emails.flush();
        } catch (DataIntegrityViolationException e) {
            // The partial unique index on verified addresses fired. Between the code being issued and being
            // confirmed, somebody else verified this mailbox — they own it.
            log.info("Contact change {} refused: the address became unavailable before confirmation",
                    changeId);
            throw new NexoraException(ErrorCode.CONTACT_NOT_ACCEPTED,
                    "That address isn't available any more.");
        }

        String previousAddress = previous.getAddress();
        previous.demoteFromPrimary();
        // Removed rather than kept as a secondary. Keeping it would leave the old mailbox able to receive
        // account mail and, more importantly, would keep it occupying the verified-uniqueness slot so the
        // person could never move back to it.
        emails.delete(previous);

        record.complete(previous.getLookupHash(),
                com.nexora.platform.web.RequestContext.requestId(), now);
        contactChanges.save(record);

        // The principal cache keys nothing on the address, but the account row is touched by the delete
        // cascade path and a stale entry here has bitten this codebase before.
        principalLoader.invalidate(userId);

        events.publish(new com.nexora.identity.api.IdentityEvents.UserContactChanged(Uuid7.generate(), userId,
                "EMAIL", false, now));
        log.info("Contact change {} completed for account {}", changeId, userId);
        return previousAddress;
    }

    private byte[] lookupHashFor(String rawAddress) {
        return Hashing.hmacSha256(contactPepper, EmailEntity.normalise(rawAddress));
    }

    private byte[] lookupHashFor(com.nexora.identity.api.PhoneNumber phone) {
        return Hashing.hmacSha256(contactPepper, phone.e164());
    }

    // ------------------------------------------------------------------ phone

    @Override
    @Transactional(readOnly = true)
    public Optional<Account> findByVerifiedPhone(com.nexora.identity.api.PhoneNumber phone) {
        return phones.findVerifiedByNormalized(phone.e164())
                .flatMap(row -> users.findById(row.getUserId()))
                .map(AccountDirectoryService::toAccount);
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<com.nexora.identity.api.PhoneNumber> verifiedPhone(UUID userId) {
        return phones.findVerifiedByUserId(userId).stream().findFirst()
                .map(row -> new com.nexora.identity.api.PhoneNumber(row.getE164()));
    }

    @Override
    @Transactional(readOnly = true)
    public boolean hasVerifiedEmail(UUID userId) {
        return emails.hasVerifiedEmail(userId);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean isPhoneTakenByVerifiedAccount(com.nexora.identity.api.PhoneNumber phone) {
        return phones.findVerifiedByNormalized(phone.e164()).isPresent();
    }

    /**
     * Swaps in a newly proven number. Insert, flush against {@code identity_phone_verified_unique}, then remove the
     * old rows — the same crash-safe order as the email change, for the same reason.
     */
    @Override
    @Transactional
    public Optional<com.nexora.identity.api.PhoneNumber> replaceVerifiedPhone(
            UUID userId, UUID changeId, com.nexora.identity.api.PhoneNumber phone, Instant now) {
        ContactChangeEntity record = null;
        if (changeId != null) {
            record = contactChanges.findById(changeId)
                    .filter(found -> found.getUserId().equals(userId))
                    .filter(found -> found.getChannel() == ContactChangeEntity.Channel.PHONE)
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
            if (record.isCompleted()) {
                throw NexoraException.conflict(ErrorCode.CONTACT_ALREADY_VERIFIED);
            }
        }

        List<PhoneEntity> previous = phones.findByUserId(userId);
        if (previous.stream().anyMatch(row -> row.isVerified() && row.getE164().equals(phone.e164()))) {
            throw new NexoraException(ErrorCode.CONTACT_NOT_ACCEPTED, "That's the number you're already using.");
        }

        phones.save(PhoneEntity.verified(Uuid7.generate(), userId, phone.e164(), lookupHashFor(phone), now));
        try {
            phones.flush();
        } catch (DataIntegrityViolationException e) {
            log.info("Phone verification for account {} refused: the number was verified elsewhere first", userId);
            throw new NexoraException(ErrorCode.CONTACT_NOT_ACCEPTED, "That number isn't available any more.");
        }

        Optional<PhoneEntity> replaced = previous.stream().filter(PhoneEntity::isVerified).findFirst();
        phones.deleteAll(previous);

        if (record != null) {
            // A change record must name what it replaced (V1024's CHECK). With no previous number there is nothing
            // to name, which is exactly why a first number never opens one.
            byte[] previousHash = replaced.map(PhoneEntity::getLookupHash).orElse(lookupHashFor(phone));
            record.complete(previousHash, com.nexora.platform.web.RequestContext.requestId(), now);
            contactChanges.save(record);
        }
        principalLoader.invalidate(userId);
        events.publish(new com.nexora.identity.api.IdentityEvents.UserVerified(Uuid7.generate(), userId, "PHONE", now));
        events.publish(new com.nexora.identity.api.IdentityEvents.UserContactChanged(Uuid7.generate(), userId,
                "PHONE", false, now));
        log.info("Phone number {} for account {}", replaced.isPresent() ? "replaced" : "added", userId);
        return replaced.map(row -> new com.nexora.identity.api.PhoneNumber(row.getE164()));
    }

    @Override
    @Transactional
    public Optional<com.nexora.identity.api.PhoneNumber> removePhone(UUID userId) {
        List<PhoneEntity> rows = phones.findByUserId(userId);
        Optional<com.nexora.identity.api.PhoneNumber> removed = rows.stream().filter(PhoneEntity::isVerified)
                .findFirst().map(row -> new com.nexora.identity.api.PhoneNumber(row.getE164()));
        phones.deleteAll(rows);
        if (!rows.isEmpty()) {
            principalLoader.invalidate(userId);
            events.publish(new com.nexora.identity.api.IdentityEvents.UserContactChanged(Uuid7.generate(), userId,
                    "PHONE", true, clock.instant()));
            log.info("Phone number removed from account {}", userId);
        }
        return removed;
    }

    /**
     * The only writer of {@code identity_user.state} outside verification.
     *
     * <p>Note that a moderation suspension does <em>not</em> come through here today. {@code moderation}
     * enforces a suspension with capability restrictions ({@code moderation_restriction}) rather than by moving
     * the account state, and that is a deliberate choice on its side: a restriction has an expiry the database
     * enforces, so a temporary suspension ends on its own rather than needing a job to notice. The admin
     * console can explicitly set {@code SUSPENDED}; that state change uses this same transaction boundary.
     */
    @Override
    @Transactional
    public void transitionState(UUID userId, NexoraPrincipal.AccountState newState, String reason,
                                Instant now) {
        // The same row lock used by security credential/session operations. A caller such as login
        // may already have loaded this entity before acquiring its own lock: refresh the managed row
        // under the lock, rather than relying on a potentially earlier persistence-context snapshot.
        UserEntity user = lockedCurrentUser(userId);

        NexoraPrincipal.AccountState current = user.getState();
        if (current == newState) {
            // Idempotent. The caller asked for a state, not a delta.
            return;
        }
        if (!current.canTransitionTo(newState)) {
            // Refused here rather than in the calling module. See AccountDirectory#transitionState.
            log.warn("Refused account state transition {} -> {} for {} ({})",
                    current, newState, userId, reason);
            throw new NexoraException(ErrorCode.CONFLICT,
                    "That change isn't available for this account right now.");
        }

        user.changeState(newState, now);
        users.save(user);
        // The single choke point for state, so every caller — users' lifecycle, auth's login reactivation, admin —
        // is covered here. The reason is deliberately not carried; see UserStateChanged.
        events.publish(new com.nexora.identity.api.IdentityEvents.UserStateChanged(Uuid7.generate(), userId,
                current, newState, now));

        // The account's abilities just changed. Without this the old state stays authoritative for up to the
        // principal cache TTL, which for a deactivation is 30 seconds of a deactivated account still posting.
        principalLoader.invalidate(userId);
        // The cached profile projection carries the state. Loud: a state change that cannot evict is refused.
        evictProfile(userId);

        log.info("Account {} moved {} -> {} ({})", userId, current, newState, reason);
    }

    private UserEntity lockedCurrentUser(UUID userId) {
        UserEntity user = users.findByIdForUpdate(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        entityManager.refresh(user, LockModeType.PESSIMISTIC_WRITE);
        return user;
    }

    // ------------------------------------------------------------------ lookup

    @Override
    @Transactional(readOnly = true)
    public Optional<Account> findByVerifiedEmail(String rawEmailAddress) {
        String normalised = EmailEntity.normalise(rawEmailAddress);
        if (normalised == null) {
            return Optional.empty();
        }
        return emails.findVerifiedByNormalized(normalised)
                .flatMap(email -> users.findById(email.getUserId()))
                .map(AccountDirectoryService::toAccount);
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Account> findByHandle(String handle) {
        return users.findByHandle(HandleNormaliser.normalise(handle))
                .map(AccountDirectoryService::toAccount);
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Account> findById(UUID userId) {
        return users.findById(userId).map(AccountDirectoryService::toAccount);
    }

    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public Optional<NexoraPrincipal.AccountState> lockStateForSecurityChange(UUID userId) {
        return users.lockStateForSecurityChange(userId).map(NexoraPrincipal.AccountState::valueOf);
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Instant> createdAt(UUID userId) {
        return users.findById(userId).map(UserEntity::getCreatedAt);
    }

    @Override
    @Transactional
    public Account updateLocalePreferences(UUID userId, String locale, String timezone) {
        String normalisedLocale = locale == null ? null : normaliseLocale(locale);
        String normalisedZone = timezone == null ? null : normaliseTimezone(timezone);

        // Serialize sparse locale/timezone and reading-language changes on the same existing row.
        UserEntity user = users.findByIdForUpdate(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        user.changeLocalePreferences(normalisedLocale, normalisedZone, clock.instant());
        users.save(user);

        // The principal carries the locale — it is what server-rendered notification and error copy is written
        // in — so a cached principal would keep answering in the old language for up to the cache TTL.
        principalLoader.invalidate(userId);
        return toAccount(user);
    }

    /**
     * A BCP-47 tag the JDK can resolve, in canonical form ({@code en-in} becomes {@code en-IN}).
     *
     * <p>Not restricted to the languages with translations: formatting of dates and numbers is locale-aware for
     * every tag, and message catalogues fall back to the default for a language they lack. Refusing a real
     * locale would be refusing somebody's correct answer to "which language do you read".
     */
    static String normaliseLocale(String raw) {
        String trimmed = raw.strip();
        java.util.Locale parsed = java.util.Locale.forLanguageTag(trimmed);
        String canonical = parsed.toLanguageTag();
        if (trimmed.isEmpty() || parsed.getLanguage().isEmpty() || "und".equals(canonical)
                || canonical.length() > 10) {
            throw NexoraException.validation("locale", "INVALID",
                    "Choose a language from the list.");
        }
        return canonical;
    }

    /** An IANA zone id ({@code Asia/Kolkata}). Offsets like {@code +05:30} are refused: they ignore DST. */
    static String normaliseTimezone(String raw) {
        String trimmed = raw.strip();
        if (trimmed.length() > 64 || !java.time.ZoneId.getAvailableZoneIds().contains(trimmed)) {
            throw NexoraException.validation("timezone", "INVALID",
                    "Choose a time zone from the list.");
        }
        return trimmed;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Account> findAllById(java.util.Collection<UUID> userIds) {
        if (userIds == null || userIds.isEmpty()) {
            return List.of();
        }
        return users.findAllByIdIn(userIds).stream()
                .map(AccountDirectoryService::toAccount)
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<Account> findActiveByHandlePrefix(String prefix, int limit) {
        String normalised = HandleNormaliser.normalise(prefix);
        if (normalised == null || normalised.isEmpty() || limit <= 0) {
            return List.of();
        }
        String pattern = normalised.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
        return users.findActiveByHandleLike(pattern, org.springframework.data.domain.Limit.of(limit)).stream()
                .map(AccountDirectoryService::toAccount)
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public java.util.Map<UUID, String> professionalKinds(java.util.Collection<UUID> userIds) {
        if (userIds == null || userIds.isEmpty()) {
            return java.util.Map.of();
        }
        java.util.Map<UUID, String> kinds = new java.util.HashMap<>();
        // The declared account type first, then the live grants over it: a grant is what unlocks the tooling, so it
        // is the stronger fact, and BUSINESS is applied last so it wins over CREATOR for an account holding both.
        for (UserEntity user : users.findAllByIdIn(userIds)) {
            String type = user.getAccountType();
            if ("CREATOR".equals(type)) {
                kinds.put(user.getId(), "CREATOR");
            } else if ("BUSINESS".equals(type) || "ORGANIZATION".equals(type)) {
                kinds.put(user.getId(), "BUSINESS");
            }
        }
        List<UserRoleEntity> grants = roles.findActiveGrants(userIds,
                List.of(com.nexora.platform.security.Role.CREATOR, com.nexora.platform.security.Role.BUSINESS),
                clock.instant());
        grants.stream()
                .filter(grant -> grant.getRole() == com.nexora.platform.security.Role.CREATOR)
                .forEach(grant -> kinds.putIfAbsent(grant.getUserId(), "CREATOR"));
        grants.stream()
                .filter(grant -> grant.getRole() == com.nexora.platform.security.Role.BUSINESS)
                .forEach(grant -> kinds.put(grant.getUserId(), "BUSINESS"));
        return java.util.Map.copyOf(kinds);
    }

    /**
     * A keyset page over every account, for background jobs.
     *
     * <p>Not exposed on any endpoint and not reachable from one: enumerating the user table is precisely the
     * capability {@code THREAT_MODEL.md} T-15 exists to deny, so this is a port method used by in-process
     * jobs only. It is on the directory rather than in each job so there is one place to look when asking
     * "what can walk the account table".
     */
    @Override
    @Transactional(readOnly = true)
    public List<Account> pageByIdAfter(UUID afterId, int limit) {
        return users.pageByIdAfter(afterId, org.springframework.data.domain.Limit.of(Math.max(1, limit)))
                .stream()
                .map(AccountDirectoryService::toAccount)
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public boolean isEmailTakenByVerifiedAccount(String rawEmailAddress) {
        String normalised = EmailEntity.normalise(rawEmailAddress);
        return normalised != null && emails.findVerifiedByNormalized(normalised).isPresent();
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<String> primaryEmailAddress(UUID userId) {
        return emails.findPrimaryByUserId(userId).map(EmailEntity::getAddress);
    }

    // ------------------------------------------------------------------ handles

    @Override
    @Transactional(readOnly = true)
    public HandleAvailability checkHandle(String rawHandle) {
        String handle = HandleNormaliser.normalise(rawHandle);

        if (!HandleNormaliser.isValid(handle)) {
            return HandleAvailability.invalid();
        }
        // Reserved and taken are reported identically. A distinct "reserved" reason would let
        // anyone enumerate the reserved list, which is operational information.
        if (reservedHandles.existsByHandle(handle)
                || users.existsByHandle(handle)
                || users.existsByHandleNormalized(HandleNormaliser.skeleton(handle))
                || handleHistory.releasedByAnotherSince(handle, HandleNormaliser.skeleton(handle), null,
                        clock.instant().minus(handlePolicy.releaseHold()))) {
            return HandleAvailability.taken(HandleNormaliser.suggestions(handle));
        }
        return HandleAvailability.free();
    }

    @Override
    @Transactional(readOnly = true)
    public HandleAvailability checkHandleFor(UUID userId, String rawHandle) {
        String handle = HandleNormaliser.normalise(rawHandle);
        if (!HandleNormaliser.isValid(handle)) {
            return HandleAvailability.invalid();
        }
        UserEntity self = users.findById(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        if (handle.equals(self.getHandle())) {
            return new HandleAvailability(false, "CURRENT", List.of());
        }
        // Reserved reports as TAKEN, exactly as the signup check does, so this route cannot enumerate the
        // reserved list either.
        if (reservedHandles.existsByHandle(handle)) {
            return HandleAvailability.taken(HandleNormaliser.suggestions(handle));
        }
        return handleCollision(handle, userId)
                ? HandleAvailability.taken(HandleNormaliser.suggestions(handle))
                : HandleAvailability.free();
    }

    @Override
    @Transactional
    public HandleChange changeHandle(UUID userId, String rawHandle, Instant now) {
        // Locked, so the cooldown read below and the history write after it are one decision: two concurrent
        // changes serialise here and the second sees the first's history row.
        UserEntity user = users.findByIdForUpdate(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        String handle = HandleNormaliser.normalise(rawHandle);
        if (!HandleNormaliser.isValid(handle)) {
            throw NexoraException.validation("handle", "INVALID_HANDLE",
                    "Usernames are 3-24 characters using letters, numbers, dots and underscores.");
        }
        String previous = user.getHandle();
        if (handle.equals(previous)) {
            throw NexoraException.validation("handle", "UNCHANGED", "That's already your username.");
        }

        Optional<Instant> next = nextHandleChangeAt(userId, now);
        if (next.isPresent()) {
            long retryAfter = Math.max(1, java.time.Duration.between(now, next.get()).toSeconds());
            throw new NexoraException(
                    ErrorCode.CONTACT_CHANGE_TOO_SOON,
                    ErrorCode.CONTACT_CHANGE_TOO_SOON.defaultMessage(),
                    List.of(),
                    // A duration, not the date, for the reason ContactChangeService gives: the instant would disclose
                    // when the previous change happened.
                    java.util.Map.of("retryAfterSeconds", retryAfter),
                    null);
        }

        // Registration's rules, with this account's own rows excluded from the collision checks.
        if (reservedHandles.existsByHandle(handle)) {
            throw NexoraException.conflict(ErrorCode.HANDLE_RESERVED);
        }
        if (handleCollision(handle, userId)) {
            throw NexoraException.conflict(ErrorCode.HANDLE_TAKEN);
        }

        user.changeHandle(handle, now);
        try {
            users.saveAndFlush(user);
        } catch (org.springframework.dao.DataIntegrityViolationException e) {
            // Two accounts racing for the same handle, or the same skeleton. The unique constraints decide; the
            // loser is told what registration would have told them.
            throw NexoraException.conflict(ErrorCode.HANDLE_TAKEN);
        }
        handleHistory.record(com.nexora.platform.id.Uuid7.generate(), userId, previous,
                HandleNormaliser.skeleton(previous), handle, now);

        // The principal carries no handle today, but every mutating method here invalidates it, and a later field
        // that did carry it would otherwise be served stale for the cache TTL.
        principalLoader.invalidate(userId);
        // Both handles, not just the new one: the old key would otherwise keep resolving to this account for the
        // HANDLE_TO_ID TTL. Loud — an unreachable cache fails the change rather than leave either entry live.
        evictHandles(previous, handle);
        evictProfile(userId);
        log.info("Account {} changed handle", userId);
        return new HandleChange(toAccount(user), previous, now.plus(handlePolicy.changeCooldown()));
    }

    @Override
    @Transactional
    public Account changeDisplayName(UUID userId, String rawDisplayName) {
        com.nexora.platform.config.EffectiveLimits limits = effectiveLimits.getIfAvailable();
        int max = (limits == null ? baseLimits : limits.current()).displayNameMaxChars();
        String name = DisplayNames.normalise(rawDisplayName, max);

        UserEntity user = users.findById(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        if (name.equals(user.getDisplayName())) {
            return toAccount(user);
        }
        user.changeDisplayName(name, clock.instant());
        users.save(user);
        // The principal carries no display name today; invalidated anyway for the reason changeHandle gives.
        principalLoader.invalidate(userId);
        evictProfile(userId);
        log.info("Account {} changed display name", userId);
        return toAccount(user);
    }

    // ------------------------------------------------------------------ profile cache

    /**
     * Drops the account's cached profile projection ({@code prof:<userId>}), now and after the transaction.
     *
     * @throws com.nexora.platform.cache.CachePort.CacheEvictionFailedException when the cache cannot confirm it;
     *         left to fail the write, as {@code CachePort} requires
     */
    private void evictProfile(UUID userId) {
        com.nexora.platform.cache.TransactionalEviction.evict(cache,
                com.nexora.platform.cache.CacheNamespace.PROFILE, com.nexora.platform.cache.CacheKey.of(userId));
    }

    /** Drops {@code handle:<handle>} for each handle, normalised as it is stored. Blank or unkeyable ones are skipped. */
    private void evictHandles(String... handles) {
        List<com.nexora.platform.cache.CacheKey> keys = new java.util.ArrayList<>(handles.length);
        for (String raw : handles) {
            String handle = HandleNormaliser.normalise(raw);
            if (handle != null && !handle.isBlank() && handle.indexOf(':') < 0 && handle.length() <= 128) {
                keys.add(com.nexora.platform.cache.CacheKey.of(handle));
            }
        }
        com.nexora.platform.cache.TransactionalEviction.evict(cache,
                com.nexora.platform.cache.CacheNamespace.HANDLE_TO_ID, keys);
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Instant> nextHandleChangeAt(UUID userId, Instant now) {
        return handleHistory.lastChangedAt(userId)
                .map(last -> last.plus(handlePolicy.changeCooldown()))
                .filter(next -> next.isAfter(now));
    }

    /**
     * Whether a handle collides with anybody other than {@code userId}: an exact match, a confusable skeleton, or a
     * handle another account released inside the hold.
     */
    private boolean handleCollision(String handle, UUID userId) {
        if (users.findByHandle(handle).filter(other -> !other.getId().equals(userId)).isPresent()) {
            return true;
        }
        if (users.findByHandleNormalized(HandleNormaliser.skeleton(handle))
                .filter(other -> !other.getId().equals(userId)).isPresent()) {
            return true;
        }
        return handleHistory.releasedByAnotherSince(handle, HandleNormaliser.skeleton(handle), userId,
                clock.instant().minus(handlePolicy.releaseHold()));
    }

    // ------------------------------------------------------------------ validation

    private void validateHandleOrThrow(String handle) {
        if (!HandleNormaliser.isValid(handle)) {
            throw NexoraException.validation("handle", "INVALID_HANDLE",
                    "Usernames are 3-24 characters using letters, numbers, dots and underscores.");
        }
        if (reservedHandles.existsByHandle(handle)) {
            throw NexoraException.conflict(ErrorCode.HANDLE_RESERVED);
        }
        if (users.existsByHandle(handle)) {
            throw NexoraException.conflict(ErrorCode.HANDLE_TAKEN);
        }
        // The confusable check. @nexora_he1p must not be registrable next to @nexora_help
        // (THREAT_MODEL.md T-30).
        if (users.existsByHandleNormalized(HandleNormaliser.skeleton(handle))) {
            throw NexoraException.conflict(ErrorCode.HANDLE_TAKEN);
        }
        // A handle an account gave up recently is held for it; see HandlePolicy#releaseHold.
        if (handleHistory.releasedByAnotherSince(handle, HandleNormaliser.skeleton(handle), null,
                        clock.instant().minus(handlePolicy.releaseHold()))) {
            throw NexoraException.conflict(ErrorCode.HANDLE_TAKEN);
        }
    }

    private void validateAgeOrThrow(LocalDate birthDate, Instant now) {
        if (birthDate == null) {
            throw NexoraException.validation("birthDate", "REQUIRED",
                    "We need your date of birth to keep Nexora age-appropriate.");
        }
        LocalDate today = now.atZone(java.time.ZoneOffset.UTC).toLocalDate();
        if (birthDate.isAfter(today)) {
            throw NexoraException.validation("birthDate", "IN_FUTURE",
                    "That date of birth is in the future.");
        }
        if (java.time.Period.between(birthDate, today).getYears() < MINIMUM_AGE_YEARS) {
            // A distinct code rather than a generic validation failure, because the client shows a
            // specific screen and, in some regions, must not offer a retry.
            throw new NexoraException(ErrorCode.AGE_REQUIREMENT_NOT_MET);
        }
    }

    private void validateRegionOrThrow(String region) {
        if (region == null || !VALID_REGIONS.contains(region)) {
            throw NexoraException.validation("region", "INVALID_REGION",
                    "We couldn't determine your region.");
        }
    }

    private static Account toAccount(UserEntity user) {
        return new Account(
                user.getId(),
                user.getHandle(),
                user.getDisplayName(),
                user.getState(),
                // Unknown age reads as a minor, which is the protective interpretation and the one
                // PrivacyDecisionServiceImpl and ConsentPurpose.availableTo already take. This branch previously
                // returned ADULT_18_PLUS — the permissive one — so the platform disagreed with itself about what
                // a null age band means, and the disagreement resolved in favour of collecting more data about
                // somebody whose age we do not know.
                //
                // Currently unreachable: identity_user.age_band is NOT NULL with a CHECK, so this branch is dead
                // code. That is exactly why it was worth fixing rather than leaving — a dead branch survives
                // until something makes the column nullable, and then it is load-bearing, wrong, and nobody
                // remembers it is there.
                //
                // MINOR_UNDER_13 rather than MINOR_13_17, because it is the stricter of the two: under-13
                // accounts are refused analytics entirely rather than given a restricted subset. If the age is
                // unknown, the narrower assumption is the correct one.
                user.getAgeBand() == null
                        ? NexoraPrincipal.AgeBand.MINOR_UNDER_13
                        : user.getAgeBand(),
                user.getLocale(),
                user.getTimezone(),
                user.getRegion(),
                user.getCountryCode(),
                user.isRestrictedProcessing(),
                user.isStaff());
    }
}
