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
import com.nexora.profiles.api.ProfileView;
import com.nexora.profiles.infrastructure.ProfileRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.Optional;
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
public class ProfileService {

    private static final Logger log = LoggerFactory.getLogger(ProfileService.class);

    private final ProfileRepository profiles;
    private final AccountDirectory accounts;
    private final PrivacyDecisionService privacy;
    private final SocialGraph socialGraph;
    private final Clock clock;

    public ProfileService(ProfileRepository profiles,
                          AccountDirectory accounts,
                          PrivacyDecisionService privacy,
                          SocialGraph socialGraph,
                          Clock clock) {
        this.profiles = profiles;
        this.accounts = accounts;
        this.privacy = privacy;
        this.socialGraph = socialGraph;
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
                label(relationship, isSelf).name(),
                canMessage(settings, relationship, isSelf),
                isSelf);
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
        ProfileEntity profile = profiles.findById(viewer.userId())
                .orElseGet(() -> new ProfileEntity(viewer.userId(), clock.instant()));

        profile.apply(bio, pronouns, location, website, workplace, education);
        profiles.save(profile);

        log.info("Profile updated for {}", viewer.userId());
        return own(viewer);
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

    private static ProfileView.RelationshipLabel label(Relationship relationship, boolean isSelf) {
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
        return ProfileView.RelationshipLabel.NONE;
    }
}
