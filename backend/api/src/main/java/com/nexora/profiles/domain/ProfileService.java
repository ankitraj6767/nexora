package com.nexora.profiles.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.profiles.api.ProfileSummary;
import com.nexora.profiles.api.ProfileView;
import com.nexora.profiles.infrastructure.ProfileRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Reads and writes profiles, through the privacy gate.
 *
 * <p>Every read here goes through {@link PrivacyDecisionService}. There is no "internal" path that skips
 * it, and no variant that trusts the caller to have checked already — the moment such a path exists,
 * something calls it by accident.
 *
 * <h2>Field-level gating, not all-or-nothing</h2>
 * A profile can be public while its location is followers-only. That is why the view is assembled field by
 * field rather than returned wholesale: coarser gating would force users to choose between a completely
 * open profile and an unusable one, and most people want something in between.
 *
 * <p>Withheld fields are simply absent from the response. They are never replaced with a
 * "hidden" marker, because a marker tells a stranger that the field has a value worth hiding.
 */
@Service
public class ProfileService implements com.nexora.profiles.api.ProfileSummaries {

    private static final Logger log = LoggerFactory.getLogger(ProfileService.class);

    private final ProfileRepository profiles;
    private final AccountDirectory accounts;
    private final PrivacyDecisionService privacy;
    private final SocialGraph socialGraph;
    private final com.nexora.media.api.MediaAccess media;
    private final Clock clock;
    /** Null only for unit tests built with the legacy constructor; see {@link #publishChanges}. */
    private final com.nexora.platform.event.DomainEventPublisher events;
    /**
     * The viewer-independent profile hot cache. Consulted for the row data only — every gate below still runs per
     * read. {@link ProfileCache#uncached()} for the legacy constructors.
     */
    private final ProfileCache cache;
    /**
     * Profile links (V1074). Null only for unit tests built with a constructor that predates them: links are then
     * empty and {@code websiteUrl} is written as it was before. Read per view, not cached in {@link ProfileProjection}.
     */
    private final com.nexora.profiles.infrastructure.ProfileLinkRepository links;
    /** The birthday's source (V1074). Null as for {@link #links}; no birthday is then shown to anybody. */
    private final com.nexora.identity.api.BirthDates birthDates;

    public ProfileService(ProfileRepository profiles,
                          AccountDirectory accounts,
                          PrivacyDecisionService privacy,
                          SocialGraph socialGraph,
                          com.nexora.media.api.MediaAccess media,
                          Clock clock) {
        this(profiles, accounts, privacy, socialGraph, media, clock, null, ProfileCache.uncached());
    }

    public ProfileService(ProfileRepository profiles,
                          AccountDirectory accounts,
                          PrivacyDecisionService privacy,
                          SocialGraph socialGraph,
                          com.nexora.media.api.MediaAccess media,
                          Clock clock,
                          com.nexora.platform.event.DomainEventPublisher events) {
        this(profiles, accounts, privacy, socialGraph, media, clock, events, ProfileCache.uncached());
    }

    public ProfileService(ProfileRepository profiles,
                          AccountDirectory accounts,
                          PrivacyDecisionService privacy,
                          SocialGraph socialGraph,
                          com.nexora.media.api.MediaAccess media,
                          Clock clock,
                          com.nexora.platform.event.DomainEventPublisher events,
                          ProfileCache cache) {
        this(profiles, accounts, privacy, socialGraph, media, clock, events, cache, null, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ProfileService(ProfileRepository profiles,
                          AccountDirectory accounts,
                          PrivacyDecisionService privacy,
                          SocialGraph socialGraph,
                          com.nexora.media.api.MediaAccess media,
                          Clock clock,
                          com.nexora.platform.event.DomainEventPublisher events,
                          ProfileCache cache,
                          com.nexora.profiles.infrastructure.ProfileLinkRepository links,
                          com.nexora.identity.api.BirthDates birthDates) {
        this.links = links;
        this.birthDates = birthDates;
        this.cache = cache;
        this.events = events;
        this.profiles = profiles;
        this.accounts = accounts;
        this.privacy = privacy;
        this.socialGraph = socialGraph;
        this.media = media;
        this.clock = clock;
    }

    /**
     * Reads a profile by handle.
     *
     * @throws NexoraException {@code USER_NOT_FOUND} when the account does not exist <b>or</b> is not
     *         visible to this viewer. The two are indistinguishable, deliberately
     */
    @Transactional(readOnly = true)
    public ProfileView byHandle(NexoraPrincipal viewer, String handle) {
        ProfileProjection projection = resolveHandle(handle)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        return view(viewer, projection);
    }

    @Transactional(readOnly = true)
    public ProfileView byId(NexoraPrincipal viewer, UUID userId) {
        ProfileProjection projection = projection(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        return view(viewer, projection);
    }

    /**
     * Handle → projection, through {@code HANDLE_TO_ID} then {@code PROFILE}.
     *
     * <p>The resolved projection must still carry the handle that was asked for. If it does not, the mapping is
     * stale — an eviction was lost, or the handle was released and claimed by somebody else — and the lookup is
     * redone against identity, uncached, and the cache corrected. Without that check a lost eviction would route
     * a handle to its previous owner for up to the {@code HANDLE_TO_ID} TTL.
     */
    private Optional<ProfileProjection> resolveHandle(String handle) {
        Optional<UUID> id = cache.idForHandle(handle,
                () -> accounts.findByHandle(handle).map(AccountDirectory.Account::userId));
        if (id.isEmpty()) {
            // HANDLE_TO_ID does not cache absence, so empty is always identity's own answer.
            return Optional.empty();
        }
        String wanted = ProfileCache.normaliseHandle(handle);
        Optional<ProfileProjection> cached = projection(id.get());
        if (cached.isPresent() && (wanted == null || wanted.equals(cached.get().handle()))) {
            // wanted is null only for a shape the cache never keys, so id came straight from identity.
            return cached;
        }
        Optional<ProfileProjection> fresh = accounts.findByHandle(handle)
                .map(account -> ProfileProjection.of(account, profiles.findById(account.userId()).orElse(null)));
        fresh.ifPresent(projection -> {
            cache.remember(projection);
            cache.rememberHandle(handle, projection.userId());
        });
        return fresh;
    }

    /** One account's projection, read through {@code PROFILE}. */
    private Optional<ProfileProjection> projection(UUID userId) {
        return cache.byId(userId, () -> loadProjection(userId));
    }

    private Optional<ProfileProjection> loadProjection(UUID userId) {
        return accounts.findById(userId)
                .map(account -> ProfileProjection.of(account, profiles.findById(userId).orElse(null)));
    }

    /** The batch loader for {@link ProfileCache#byIds}: two queries for the whole set, as before the cache. */
    private List<ProfileProjection> loadProjections(Set<UUID> userIds) {
        Map<UUID, ProfileEntity> rows = profiles.findAllById(userIds).stream()
                .collect(java.util.stream.Collectors.toMap(ProfileEntity::getUserId, row -> row));
        List<ProfileProjection> loaded = new ArrayList<>(userIds.size());
        for (AccountDirectory.Account account : accounts.findAllById(userIds)) {
            loaded.add(ProfileProjection.of(account, rows.get(account.userId())));
        }
        return loaded;
    }

    /** The viewer's own profile. Never gated: an account can always see itself. */
    @Transactional(readOnly = true)
    public ProfileView own(NexoraPrincipal viewer) {
        return byId(viewer, viewer.userId());
    }

    /**
     * Resolves a set of user ids to renderable summaries.
     *
     * <p>The batch counterpart to {@link #byHandle}, and the answer to a structural gap rather than a
     * convenience: every list surface in the product receives bare user ids — friends, blocks, friend
     * requests, follow requests, notification actors — and before this there was no endpoint that could
     * turn one into a name.
     *
     * <h2>Denied ids are omitted, not reported</h2>
     * An id the viewer may not see is simply absent from the result. Returning a tombstone row would
     * confirm that the id names a real account, and the profile gate returns {@code USER_NOT_FOUND}
     * specifically so that a hidden account and a nonexistent one are indistinguishable. A caller that
     * receives fewer summaries than it sent ids has learned exactly what it is entitled to learn.
     *
     * <p>This means the result is <b>not</b> parallel to the input and callers must key by
     * {@code userId} rather than by position. That is deliberate: a positional API would force a
     * placeholder into every gap.
     *
     * <h2>Order</h2>
     * Unspecified, and callers must not depend on it. The caller already has the ids in the order it
     * wants them — that ordering came from its own list query — so preserving it here would be
     * duplicating information the caller holds while implying the server chose it.
     *
     * @param ids at most a page worth; the controller enforces the ceiling
     * @return one summary per visible id, in unspecified order
     */
    @Transactional(readOnly = true)
    public List<ProfileSummary> summaries(NexoraPrincipal viewer, Collection<UUID> ids) {
        if (ids == null || ids.isEmpty()) {
            return List.of();
        }

        // Deduplicated before anything else. A caller assembling ids from a notification tray will
        // legitimately have the same actor several times, and paying for it more than once — including in
        // the rate-limit budget below — would penalise the common case.
        Set<UUID> distinct = new LinkedHashSet<>(ids);

        Map<UUID, PrivacyDecision> decisions = privacy.canViewProfileBatch(viewer, distinct);
        Set<UUID> visible = decisions.entrySet().stream()
                .filter(entry -> entry.getValue().isAllowed())
                .map(Map.Entry::getKey)
                .collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new));

        if (visible.isEmpty()) {
            return List.of();
        }

        // The rows come through the PROFILE cache: one batch read for the page, then two batch loads (accounts for
        // handle and display name, profiles for the avatar and the verified flag) for whatever missed. Neither is
        // per-id. Only ids that passed the gate above are ever looked up, so the cache cannot widen what is shown.
        Map<UUID, ProfileProjection> projections = cache.byIds(visible, this::loadProjections);

        List<ProfileSummary> summaries = new ArrayList<>(visible.size());
        for (UUID id : visible) {
            ProfileProjection projection = projections.get(id);
            if (projection != null) {
                summaries.add(projection.toSummary());
            }
        }

        if (summaries.size() < distinct.size()) {
            // Debug rather than warn: a shortfall is the normal, correct outcome whenever a list contains
            // somebody the viewer has blocked or who has gone private. It is logged at all because a
            // *total* shortfall on a surface that should be populated is a useful signal during an
            // incident.
            log.debug("Hydrated {} of {} requested profile summaries for viewer {}",
                    summaries.size(), distinct.size(),
                    viewer == null || viewer.isAnonymous() ? null : viewer.userId());
        }

        return summaries;
    }

    /**
     * The {@link com.nexora.profiles.api.ProfileSummaries} port: the same batch read, keyed by id.
     *
     * <p>Delegates to {@link #summaries(NexoraPrincipal, Collection)} rather than duplicating it, so the
     * gating cannot diverge between the endpoint clients call and the port other modules call. Keyed rather
     * than listed because every server-side caller looks rows up by id — it holds the ordering already.
     */
    @Override
    @Transactional(readOnly = true)
    public Map<UUID, ProfileSummary> summariesOf(NexoraPrincipal viewer, Collection<UUID> userIds) {
        List<ProfileSummary> resolved = summaries(viewer, userIds);
        Map<UUID, ProfileSummary> byId = new java.util.LinkedHashMap<>(resolved.size());
        resolved.forEach(summary -> byId.put(summary.userId(), summary));
        return Map.copyOf(byId);
    }

    /**
     * Assembles the view, applying the gate then each field's own setting.
     *
     * <p>Loads the relationship and settings once and reuses them for every field check. Asking the gate
     * per field would re-resolve both, turning one profile read into a dozen relationship lookups.
     */
    private ProfileView view(NexoraPrincipal viewer, ProfileProjection account) {
        // Uncached, every read: the projection says what the row holds, never who may see it.
        PrivacyDecision gate = privacy.canViewProfile(viewer, account.userId());
        if (gate.isDenied()) {
            log.debug("Profile {} withheld from viewer {} by rule {}",
                    account.userId(), viewer == null ? null : viewer.userId(), gate.rule());
            gate.enforce();
        }

        boolean isSelf = viewer != null && !viewer.isAnonymous()
                && viewer.userId().equals(account.userId());

        Relationship relationship = privacy.relationshipFor(viewer, account.userId());
        PrivacySettings settings = privacy.settingsOf(account.userId());
        ProfileProjection profile = account;

        // One query, both directions, and skipped entirely for an anonymous viewer or a self-read — see
        // SocialGraphService.pendingFriendRequests. Pending requests are deliberately not part of
        // `Relationship`: that record models settled edges and every field on it is consumed by the visibility
        // algorithm, where a pending request must grant nothing.
        SocialGraph.PendingFriendRequests pending = isSelf || viewer == null || viewer.isAnonymous()
                ? SocialGraph.PendingFriendRequests.NONE
                : socialGraph.pendingFriendRequests(viewer.userId(), account.userId());

        // Counts are shown only when the corresponding list is visible. Showing a follower count while
        // hiding the list would leak the size of a graph its owner chose to keep private, which is often
        // the sensitive part.
        SocialGraph.Counts counts = socialGraph.counts(account.userId());
        boolean followersVisible = visible(settings, PrivacySetting.FOLLOWERS_LIST_VISIBILITY,
                relationship, isSelf);
        boolean followingVisible = visible(settings, PrivacySetting.FOLLOWING_LIST_VISIBILITY,
                relationship, isSelf);
        boolean friendsVisible = visible(settings, PrivacySetting.FRIENDS_LIST_VISIBILITY,
                relationship, isSelf);

        UUID avatarId = profile.avatarMediaId();
        UUID coverId = profile.coverMediaId();
        Map<UUID, com.nexora.media.api.MediaView> rendered = renderImages(avatarId, coverId);
        // The owner's showBirthYear, for the edit form; not in the cached projection, so read on self-reads only.
        Boolean ownShowBirthYear = isSelf && links != null ? showBirthYearOf(account.userId()) : null;

        return new ProfileView(
                account.userId(),
                account.handle(),
                account.displayName(),
                field(Optional.ofNullable(profile.bio()), settings,
                        PrivacySetting.PROFILE_BIO_VISIBILITY, relationship, isSelf),
                profile.pronouns(),
                field(Optional.ofNullable(profile.locationText()), settings,
                        PrivacySetting.PROFILE_LOCATION_VISIBILITY, relationship, isSelf),
                profile.websiteUrl(),
                field(Optional.ofNullable(profile.workplace()), settings,
                        PrivacySetting.PROFILE_WORK_EDUCATION_VISIBILITY, relationship, isSelf),
                field(Optional.ofNullable(profile.education()), settings,
                        PrivacySetting.PROFILE_WORK_EDUCATION_VISIBILITY, relationship, isSelf),
                profile.avatarMediaId(),
                profile.avatarBlurhash(),
                profile.coverMediaId(),
                profile.verified(),
                null,
                followersVisible ? counts.followers() : null,
                followingVisible ? counts.following() : null,
                friendsVisible ? counts.friends() : null,
                label(relationship, isSelf, pending).name(),
                pending.outgoingId(),
                pending.incomingId(),
                canMessage(settings, relationship, isSelf),
                isSelf,
                avatarId == null ? null : rendered.get(avatarId),
                coverId == null ? null : rendered.get(coverId),
                indexable(account.state(), account.ageBand(), settings),
                canSchedulePosts(viewer, isSelf),
                linksOf(account.userId()),
                birthdayFor(account, settings, relationship, isSelf, ownShowBirthYear),
                ownShowBirthYear);
    }

    /** The profile's links in order (V1074). Not in the cached projection: one indexed read of at most five rows. */
    private List<ProfileView.Link> linksOf(UUID userId) {
        if (links == null) {
            return List.of();
        }
        return links.findByUserIdOrderBySortOrderAsc(userId).stream()
                .map(link -> new ProfileView.Link(link.getUrl(), link.getLabel()))
                .toList();
    }

    /** Replaces the whole list: at most five short rows, and the order is the point. */
    private void replaceLinks(UUID userId, List<ProfileView.Link> next) {
        links.deleteAllOfUser(userId);
        java.time.Instant now = clock.instant();
        List<ProfileLinkEntity> rows = new ArrayList<>(next.size());
        for (int i = 0; i < next.size(); i++) {
            ProfileView.Link link = next.get(i);
            rows.add(new ProfileLinkEntity(com.nexora.platform.id.Uuid7.generate(), userId, link.url(), link.label(),
                    i, now));
        }
        links.saveAll(rows);
    }

    /** Whether a submitted {@code websiteUrl} is what is already stored (blank matching none). */
    private static boolean sameAsStored(String submitted, String stored) {
        String value = submitted == null ? "" : submitted.strip();
        return stored == null ? value.isEmpty() : value.equals(stored);
    }

    private boolean showBirthYearOf(UUID userId) {
        return profiles.findById(userId).map(ProfileEntity::isShowBirthYear).orElse(false);
    }

    private ProfileView.Birthday birthdayFor(ProfileProjection account, PrivacySettings settings,
                                             Relationship relationship, boolean isSelf, Boolean ownShowBirthYear) {
        if (birthDates == null) {
            return null;
        }
        return birthday(isSelf, account.ageBand(), settings, relationship,
                () -> birthDates.birthDateOf(account.userId()),
                () -> ownShowBirthYear != null ? ownShowBirthYear : showBirthYearOf(account.userId()));
    }

    /**
     * {@link ProfileView#birthday()}: the gate, as a pure function so owner, other viewer and minor are pinned
     * directly.
     *
     * <ul>
     *   <li>The owner always sees their own, year included — it is their data, and the edit form needs it.</li>
     *   <li>A minor's birthday is never shown to anybody else, whatever {@code birthday_visibility} holds. Checked
     *       here explicitly, like {@link #indexable}, rather than trusted to the settings write refusing it: a rule
     *       that lives only on the write path is one migration away from not holding. An unknown age band is treated
     *       as a minor's, the protective reading.</li>
     *   <li>Anybody else needs {@code privacy.profile.birthday_visibility} to admit their relationship; the default
     *       {@code NO_ONE} admits nobody. The year needs {@code showBirthYear} as well.</li>
     * </ul>
     *
     * <p>The date is read only after the gate passes, so a denied view never touches it.
     */
    static ProfileView.Birthday birthday(boolean isSelf,
                                         com.nexora.platform.security.NexoraPrincipal.AgeBand ageBand,
                                         PrivacySettings settings,
                                         Relationship relationship,
                                         java.util.function.Supplier<Optional<java.time.LocalDate>> birthDate,
                                         java.util.function.BooleanSupplier showBirthYear) {
        if (!isSelf) {
            if (ageBand == null || ageBand.isMinor()) {
                return null;
            }
            if (!settings.level(PrivacySetting.PROFILE_BIRTHDAY_VISIBILITY).satisfiedBy(relationship)) {
                return null;
            }
        }
        Optional<java.time.LocalDate> date = birthDate.get();
        if (date == null || date.isEmpty()) {
            return null;
        }
        java.time.LocalDate value = date.get();
        Integer year = isSelf || showBirthYear.getAsBoolean() ? value.getYear() : null;
        return new ProfileView.Birthday(value.getMonthValue(), value.getDayOfMonth(), year);
    }

    /**
     * {@link ProfileView#canSchedulePosts()}: the viewer's own permission on a self-read, null otherwise.
     *
     * <p>Null rather than false for another account's profile, so the field is absent there instead of reporting a
     * role fact — "false" on a stranger's profile would still tell the reader that stranger is not a creator.
     */
    static Boolean canSchedulePosts(NexoraPrincipal viewer, boolean isSelf) {
        if (!isSelf) {
            return null;
        }
        return viewer.hasPermission(com.nexora.platform.security.Permission.POSTS_SCHEDULE_WRITE_OWN);
    }

    /**
     * {@link ProfileView#indexable()}: the rule {@code PrivacySettingsService#isSearchEngineIndexable} states, plus
     * account state, computed from the settings this view already loaded rather than with a second read.
     *
     * <p>The minor check is explicit and not left to the settings defaults. A minor's defaults already keep
     * {@code search_engine_indexing} off, but a default is a starting point, and "never index a minor" is a rule.
     */
    static boolean indexable(AccountDirectory.Account account, PrivacySettings settings) {
        return indexable(account.state(), account.ageBand(), settings);
    }

    /** {@link #indexable(AccountDirectory.Account, PrivacySettings)} from the fields a projection carries. */
    static boolean indexable(NexoraPrincipal.AccountState state, NexoraPrincipal.AgeBand ageBand,
                             PrivacySettings settings) {
        return state == com.nexora.platform.security.NexoraPrincipal.AccountState.ACTIVE
                && ageBand != null
                && !ageBand.isMinor()
                && settings.flag(PrivacySetting.SEARCH_ENGINE_INDEXING)
                && settings.level(PrivacySetting.PROFILE_VISIBILITY) == com.nexora.privacy.api.PrivacyLevel.EVERYONE;
    }

    /**
     * One batch render for both images. A failure degrades to initials rather than failing the profile: a
     * storage signing hiccup must not make somebody's whole profile unreadable.
     */
    private Map<UUID, com.nexora.media.api.MediaView> renderImages(UUID avatarId, UUID coverId) {
        List<UUID> ids = new ArrayList<>(2);
        if (avatarId != null) {
            ids.add(avatarId);
        }
        if (coverId != null) {
            ids.add(coverId);
        }
        if (ids.isEmpty()) {
            return Map.of();
        }
        try {
            return media.renderAll(ids);
        } catch (RuntimeException e) {
            log.warn("Could not render profile images: {}", e.toString());
            return Map.of();
        }
    }

    /**
     * Updates the viewer's own profile.
     *
     * <p>Creates the row on first edit. A new account has no profile row, and pre-creating one for every
     * registration would write a table full of entirely null rows.
     */
    @Transactional
    public ProfileView update(NexoraPrincipal viewer,
                              Optional<String> bio,
                              Optional<String> pronouns,
                              Optional<String> location,
                              Optional<String> website,
                              Optional<String> workplace,
                              Optional<String> education) {
        return update(viewer, bio, pronouns, location, website, workplace, education,
                ImageChange.KEEP, ImageChange.KEEP);
    }

    /**
     * An avatar or cover change: keep, clear, or set to one of the caller's own uploaded assets.
     *
     * @param mediaId the asset for {@code SET}; ignored otherwise
     */
    public record ImageChange(Kind kind, UUID mediaId) {
        public enum Kind { KEEP, CLEAR, SET }

        public static final ImageChange KEEP = new ImageChange(Kind.KEEP, null);
        public static final ImageChange CLEAR = new ImageChange(Kind.CLEAR, null);

        public static ImageChange set(UUID mediaId) {
            return new ImageChange(Kind.SET, mediaId);
        }
    }

    @Transactional
    public ProfileView update(NexoraPrincipal viewer,
                              Optional<String> bio,
                              Optional<String> pronouns,
                              Optional<String> location,
                              Optional<String> website,
                              Optional<String> workplace,
                              Optional<String> education,
                              ImageChange avatar,
                              ImageChange cover) {
        return update(viewer, Optional.empty(), bio, pronouns, location, website, workplace, education,
                avatar, cover);
    }

    /**
     * Updates the viewer's own profile, optionally including the display name.
     *
     * <h2>The display name is identity's, not this module's</h2>
     * It lives on {@code identity_user}, beside the handle, because every list surface in the product hydrates it
     * from {@code AccountDirectory} in the same batch as the handle. So it is changed <em>through</em>
     * {@link AccountDirectory#changeDisplayName}, which owns the validation (see {@code DisplayNames}), rather than
     * copied into {@code profiles_profile} where it would go stale everywhere that reads it from identity.
     *
     * <p>Applied first, inside this transaction: an invalid name refuses the whole PATCH with a
     * {@code displayName} field error, and nothing else in the request is half-applied.
     *
     * @param displayName absent leaves the name alone. Present is always "set" — unlike the profile fields there is
     *                    no "clear", because an account without a name has nothing to render, so an empty or blank
     *                    value is refused with {@code BLANK}
     */
    @Transactional
    public ProfileView update(NexoraPrincipal viewer,
                              Optional<String> displayName,
                              Optional<String> bio,
                              Optional<String> pronouns,
                              Optional<String> location,
                              Optional<String> website,
                              Optional<String> workplace,
                              Optional<String> education,
                              ImageChange avatar,
                              ImageChange cover) {
        return update(viewer, displayName, bio, pronouns, location, website, workplace, education, avatar, cover,
                Optional.empty(), Optional.empty());
    }

    /**
     * The full edit, including profile links and {@code showBirthYear} (V1074).
     *
     * <h2>Links and the legacy {@code websiteUrl}</h2>
     * {@code links} present replaces the whole list (validated by {@link ProfileLinkRules#normalise}) and
     * {@code website} is ignored. Otherwise a {@code website} that differs from the stored one is an edit of the
     * first link ({@link ProfileLinkRules#withWebsite}) — which is how a client that predates links keeps working. A
     * {@code website} equal to what is stored is a no-op and is not re-validated, so a client re-sending a value saved
     * before the URL rule existed is not refused for a field it did not touch. {@code profiles_profile.website_url}
     * always mirrors the first link after a links change.
     *
     * @param newLinks      absent leaves the links alone; an empty list clears them
     * @param showBirthYear absent leaves it alone
     */
    @Transactional
    public ProfileView update(NexoraPrincipal viewer,
                              Optional<String> displayName,
                              Optional<String> bio,
                              Optional<String> pronouns,
                              Optional<String> location,
                              Optional<String> website,
                              Optional<String> workplace,
                              Optional<String> education,
                              ImageChange avatar,
                              ImageChange cover,
                              Optional<List<ProfileLinkRules.LinkInput>> newLinks,
                              Optional<Boolean> showBirthYear) {
        // Validated before anything is written, so a refused link list leaves the rest of the PATCH unapplied too.
        Optional<List<ProfileView.Link>> requestedLinks = links == null
                ? Optional.empty()
                : newLinks.map(ProfileLinkRules::normalise);

        String displayNameBefore = displayName.isEmpty() ? null
                : accounts.findById(viewer.userId()).map(AccountDirectory.Account::displayName).orElse(null);
        String displayNameAfter = displayName
                .map(name -> {
                    AccountDirectory.Account changed = accounts.changeDisplayName(viewer.userId(), name);
                    // The normalised name identity stored; the raw input when a stub returns nothing.
                    return changed == null ? name : changed.displayName();
                })
                .orElse(displayNameBefore);

        // Sparse edits must merge against the current committed profile, even when its optional row
        // does not exist yet. Take the owner-scoped transaction lock after the identity name change
        // above, preserving identity-before-profile ordering.
        profiles.lockEdit(viewer.userId());
        ProfileEntity profile = profiles.findById(viewer.userId())
                .orElseGet(() -> new ProfileEntity(viewer.userId(), clock.instant()));
        List<ProfileView.Link> linksBefore = linksOf(viewer.userId());
        FieldSnapshot before = FieldSnapshot.of(profile, linksBefore);
        List<ProfileView.Link> linksAfter = linksBefore;

        if (links == null) {
            // Built without the link store (a unit test predating V1074): the website is written as before.
            profile.apply(bio, pronouns, location, website, workplace, education);
        } else {
            profile.apply(bio, pronouns, location, Optional.empty(), workplace, education);
            boolean websiteEdit = requestedLinks.isEmpty() && website.isPresent()
                    && !sameAsStored(website.get(), profile.getWebsiteUrl());
            if (requestedLinks.isPresent() || websiteEdit) {
                linksAfter = requestedLinks.orElseGet(() -> ProfileLinkRules.withWebsite(linksBefore, website.get()));
                profile.setWebsiteUrl(ProfileLinkRules.firstUrl(linksAfter).orElse(null));
                if (!linksAfter.equals(linksBefore)) {
                    replaceLinks(viewer.userId(), linksAfter);
                }
            }
        }
        showBirthYear.ifPresent(profile::setShowBirthYear);
        applyImage(viewer, avatar, com.nexora.media.api.MediaAccess.AttachmentTarget.PROFILE_AVATAR,
                profile);
        applyImage(viewer, cover, com.nexora.media.api.MediaAccess.AttachmentTarget.PROFILE_COVER,
                profile);
        profiles.save(profile);
        // An unreachable cache still fails the edit. Repeat eviction after transaction completion to remove stale
        // projections a concurrent reader could have loaded before the new rows became visible.
        cache.evict(viewer.userId());

        publishChanges(viewer.userId(), changedFields(before, FieldSnapshot.of(profile, linksAfter),
                !java.util.Objects.equals(displayNameBefore, displayNameAfter)));

        log.info("Profile updated for {}", viewer.userId());
        // A read-through after eviction could use the old projection prepared by a concurrent reader, or publish
        // this transaction's uncommitted fields to shared cache. Render the same gated view from this transaction.
        ProfileProjection receipt = loadProjection(viewer.userId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        return view(viewer, receipt);
    }

    /**
     * Attaches the new image through {@code media}, which is where ownership is enforced: another account's
     * asset is a {@code 403} there, so a client cannot put somebody else's photo on its profile by id.
     *
     * <p>The previous image is detached first, so the replaced photo stops being "in use" and can be deleted
     * by its owner — and so the same asset cannot be both the old and the new avatar in the attachment table.
     */
    private void applyImage(NexoraPrincipal viewer, ImageChange change,
                            com.nexora.media.api.MediaAccess.AttachmentTarget target, ProfileEntity profile) {
        if (change == null || change.kind() == ImageChange.Kind.KEEP) {
            return;
        }
        boolean isAvatar = target == com.nexora.media.api.MediaAccess.AttachmentTarget.PROFILE_AVATAR;
        media.detachAll(target, viewer.userId());
        if (change.kind() == ImageChange.Kind.CLEAR) {
            if (isAvatar) {
                profile.setAvatar(null, null);
            } else {
                profile.setCover(null);
            }
            return;
        }
        List<UUID> attached = media.attach(viewer.userId(), target, viewer.userId(),
                List.of(change.mediaId()));
        if (attached.isEmpty()) {
            // Absent, deleted, or already in use elsewhere (a photo attached to a post is that post's).
            throw NexoraException.validation(isAvatar ? "avatarMediaId" : "coverMediaId", "UNAVAILABLE",
                    "That photo can't be used. Upload it again and try once more.");
        }
        if (isAvatar) {
            com.nexora.media.api.MediaView view = media.renderAll(attached).get(change.mediaId());
            profile.setAvatar(change.mediaId(), view == null ? null : view.blurhash());
        } else {
            profile.setCover(change.mediaId());
        }
    }

    // ------------------------------------------------------------------ ProfileUpdated

    /**
     * The values {@code ProfileUpdated} compares, taken before and after an edit.
     *
     * <p>Held in memory for the length of one request and never logged or published — {@code toString} is
     * overridden for that reason. Only the <em>names</em> of the fields that differ leave this method.
     */
    record FieldSnapshot(String bio, String pronouns, String location, String website, String workplace,
                         String education, UUID avatar, UUID cover, List<ProfileView.Link> links,
                         boolean showBirthYear) {

        /** Without the V1074 fields: no links, year hidden. */
        FieldSnapshot(String bio, String pronouns, String location, String website, String workplace,
                      String education, UUID avatar, UUID cover) {
            this(bio, pronouns, location, website, workplace, education, avatar, cover, List.of(), false);
        }

        static FieldSnapshot of(ProfileEntity profile) {
            return of(profile, List.of());
        }

        static FieldSnapshot of(ProfileEntity profile, List<ProfileView.Link> links) {
            return new FieldSnapshot(profile.getBio(), profile.getPronouns(), profile.getLocationText(),
                    profile.getWebsiteUrl(), profile.getWorkplace(), profile.getEducation(),
                    profile.getAvatarMediaId(), profile.getCoverMediaId(), List.copyOf(links),
                    profile.isShowBirthYear());
        }

        @Override
        public String toString() {
            return "FieldSnapshot[redacted]";
        }
    }

    /**
     * Which fields an edit changed, in the stable order {@link com.nexora.profiles.api.ProfileEvents.ProfileUpdated}
     * documents. Empty when the PATCH re-sent the current values.
     */
    static List<String> changedFields(FieldSnapshot before, FieldSnapshot after, boolean displayNameChanged) {
        List<String> changed = new ArrayList<>(9);
        if (displayNameChanged) {
            changed.add("displayName");
        }
        if (!java.util.Objects.equals(before.bio(), after.bio())) {
            changed.add("bio");
        }
        if (!java.util.Objects.equals(before.pronouns(), after.pronouns())) {
            changed.add("pronouns");
        }
        if (!java.util.Objects.equals(before.location(), after.location())) {
            changed.add("location");
        }
        if (!java.util.Objects.equals(before.website(), after.website())) {
            changed.add("website");
        }
        if (!java.util.Objects.equals(before.workplace(), after.workplace())) {
            changed.add("workplace");
        }
        if (!java.util.Objects.equals(before.education(), after.education())) {
            changed.add("education");
        }
        if (!java.util.Objects.equals(before.avatar(), after.avatar())) {
            changed.add("avatar");
        }
        if (!java.util.Objects.equals(before.cover(), after.cover())) {
            changed.add("cover");
        }
        if (!java.util.Objects.equals(before.links(), after.links())) {
            changed.add("links");
        }
        if (before.showBirthYear() != after.showBirthYear()) {
            changed.add("showBirthYear");
        }
        return List.copyOf(changed);
    }

    /**
     * Appends {@code ProfileUpdated} in this transaction, so the event exists exactly when the edit does.
     *
     * <p>{@code events} is null only for a unit test built with the six-argument constructor; the Spring bean is
     * always built with the publisher.
     */
    private void publishChanges(UUID userId, List<String> changed) {
        if (changed.isEmpty() || events == null) {
            return;
        }
        events.publish(com.nexora.profiles.api.ProfileEvents.ProfileUpdated.of(userId, changed, clock.instant()));
    }

    // ------------------------------------------------------------------ helpers

    /**
     * Returns a field's value, or null when the viewer may not see it.
     *
     * <p>Takes the value as an {@link Optional} so that "not set" and "not permitted" collapse to the same
     * null without the caller having to branch — which is what makes them indistinguishable on the wire.
     */
    private static String field(Optional<String> value,
                                PrivacySettings settings,
                                PrivacySetting gate,
                                Relationship relationship,
                                boolean isSelf) {
        if (value.isEmpty()) {
            return null;
        }
        return visible(settings, gate, relationship, isSelf) ? value.get() : null;
    }

    private static boolean visible(PrivacySettings settings,
                                   PrivacySetting gate,
                                   Relationship relationship,
                                   boolean isSelf) {
        if (isSelf) {
            return true;
        }
        PrivacyLevel level = settings.level(gate);
        return level.satisfiedBy(relationship);
    }

    /**
     * Whether to offer the message affordance.
     *
     * <p>Computed from the target's setting rather than left to the client, so the button is absent when
     * sending would be refused. A visible control that always fails is worse than no control.
     */
    private static boolean canMessage(PrivacySettings settings, Relationship relationship,
                                      boolean isSelf) {
        if (isSelf) {
            return false;
        }
        if (relationship != null && relationship.blocked()) {
            return false;
        }
        return settings.level(PrivacySetting.WHO_CAN_MESSAGE).satisfiedBy(relationship);
    }

    /**
     * The single label the primary action button is rendered from.
     *
     * <h2>Where {@code REQUESTED} sits in the order, and why</h2>
     * Below every settled edge and above {@code NONE}. That position is the whole decision:
     *
     * <ul>
     *   <li><b>Below {@code FRIENDS}</b> because a pending request between two accounts who are already friends
     *       is a stale row, not a state — {@code accept} settles exactly that case by reporting success — and
     *       "Requested" on a friend's profile would hide the friendship behind a button that does nothing.</li>
     *   <li><b>Below {@code FOLLOWING} and {@code MUTUAL}</b> because following and friending are separate
     *       audiences in this product. Somebody the viewer follows <em>and</em> has friend-requested is still
     *       usefully labelled by the edge that already grants visibility; the outstanding request is reported
     *       through {@code outgoingFriendRequestId} instead, so a client can show both without the label having
     *       to encode a pair.</li>
     *   <li><b>Above {@code NONE}</b> because that fall-through is what the bug was. {@code NONE} renders
     *       "Add friend", and pressing it against an outstanding request fails as a duplicate.</li>
     * </ul>
     *
     * <p>Outgoing only. An <em>incoming</em> request leaves the label alone: the viewer has taken no action, and
     * the button that profile needs is "Accept", which is driven by {@code incomingFriendRequestId} rather than
     * by a label value. Adding {@code RECEIVED} here would mean every client had to handle a seventh case to
     * render a button it can already derive from a non-null id.
     */
    // Package-private rather than private: the priority order below is the whole design decision here, and it
    // is worth pinning directly rather than through a service that needs five collaborators to stand up.
    static ProfileView.RelationshipLabel label(Relationship relationship,
                                               boolean isSelf,
                                               SocialGraph.PendingFriendRequests pending) {
        if (isSelf) {
            return ProfileView.RelationshipLabel.SELF;
        }
        if (relationship == null || relationship.viewerId() == null) {
            return ProfileView.RelationshipLabel.NONE;
        }
        if (relationship.friends()) {
            return ProfileView.RelationshipLabel.FRIENDS;
        }
        if (relationship.mutualFollow()) {
            return ProfileView.RelationshipLabel.MUTUAL;
        }
        if (relationship.viewerFollowsTarget()) {
            return ProfileView.RelationshipLabel.FOLLOWING;
        }
        if (relationship.targetFollowsViewer()) {
            return ProfileView.RelationshipLabel.FOLLOWS_YOU;
        }
        if (pending.hasOutgoing()) {
            return ProfileView.RelationshipLabel.REQUESTED;
        }
        return ProfileView.RelationshipLabel.NONE;
    }
}
