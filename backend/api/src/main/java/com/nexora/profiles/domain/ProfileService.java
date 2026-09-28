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

    public ProfileService(ProfileRepository profiles,
                          AccountDirectory accounts,
                          PrivacyDecisionService privacy,
                          SocialGraph socialGraph,
                          com.nexora.media.api.MediaAccess media,
                          Clock clock) {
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
        AccountDirectory.Account account = accounts.findByHandle(handle)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        return view(viewer, account);
    }

    @Transactional(readOnly = true)
    public ProfileView byId(NexoraPrincipal viewer, UUID userId) {
        AccountDirectory.Account account = accounts.findById(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        return view(viewer, account);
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

        // Two batch loads for the whole page: accounts for handle and display name, profiles for the
        // avatar and the verified flag. Neither is per-id.
        Map<UUID, ProfileEntity> profileRows = profiles.findAllById(visible).stream()
                .collect(java.util.stream.Collectors.toMap(ProfileEntity::getUserId, row -> row));

        List<ProfileSummary> summaries = new ArrayList<>(visible.size());
        for (AccountDirectory.Account account : accounts.findAllById(visible)) {
            ProfileEntity row = profileRows.get(account.userId());
            summaries.add(new ProfileSummary(
                    account.userId(),
                    account.handle(),
                    account.displayName(),
                    row == null ? null : row.getAvatarMediaId(),
                    row != null && row.isVerified()));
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
    private ProfileView view(NexoraPrincipal viewer, AccountDirectory.Account account) {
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
        Optional<ProfileEntity> profile = profiles.findById(account.userId());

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

        UUID avatarId = profile.map(ProfileEntity::getAvatarMediaId).orElse(null);
        UUID coverId = profile.map(ProfileEntity::getCoverMediaId).orElse(null);
        Map<UUID, com.nexora.media.api.MediaView> rendered = renderImages(avatarId, coverId);

        return new ProfileView(
                account.userId(),
                account.handle(),
                account.displayName(),
                field(profile.map(ProfileEntity::getBio), settings,
                        PrivacySetting.PROFILE_BIO_VISIBILITY, relationship, isSelf),
                profile.map(ProfileEntity::getPronouns).orElse(null),
                field(profile.map(ProfileEntity::getLocationText), settings,
                        PrivacySetting.PROFILE_LOCATION_VISIBILITY, relationship, isSelf),
                profile.map(ProfileEntity::getWebsiteUrl).orElse(null),
                field(profile.map(ProfileEntity::getWorkplace), settings,
                        PrivacySetting.PROFILE_WORK_EDUCATION_VISIBILITY, relationship, isSelf),
                field(profile.map(ProfileEntity::getEducation), settings,
                        PrivacySetting.PROFILE_WORK_EDUCATION_VISIBILITY, relationship, isSelf),
                profile.map(ProfileEntity::getAvatarMediaId).orElse(null),
                profile.map(ProfileEntity::getAvatarBlurhash).orElse(null),
                profile.map(ProfileEntity::getCoverMediaId).orElse(null),
                profile.map(ProfileEntity::isVerified).orElse(false),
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
                indexable(account, settings),
                canSchedulePosts(viewer, isSelf));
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
        return account.state() == com.nexora.platform.security.NexoraPrincipal.AccountState.ACTIVE
                && account.ageBand() != null
                && !account.ageBand().isMinor()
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
        displayName.ifPresent(name -> accounts.changeDisplayName(viewer.userId(), name));

        ProfileEntity profile = profiles.findById(viewer.userId())
                .orElseGet(() -> new ProfileEntity(viewer.userId(), clock.instant()));

        profile.apply(bio, pronouns, location, website, workplace, education);
        applyImage(viewer, avatar, com.nexora.media.api.MediaAccess.AttachmentTarget.PROFILE_AVATAR,
                profile);
        applyImage(viewer, cover, com.nexora.media.api.MediaAccess.AttachmentTarget.PROFILE_COVER,
                profile);
        profiles.save(profile);

        log.info("Profile updated for {}", viewer.userId());
        return own(viewer);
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
