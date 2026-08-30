package com.nexora.privacy.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.socialgraph.api.Relationship;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.UUID;

/**
 * The ordered visibility algorithm, as a pure function.
 *
 * <p>Deliberately has no repositories and no Spring dependencies beyond being a bean. Everything it needs
 * — the relationship, the author's account state, the author's settings — is passed in, already loaded.
 * Two consequences, both of which matter more than the mild inconvenience:
 *
 * <ol>
 *   <li><b>It is exhaustively testable.</b> 6 audiences × 10 relationship shapes × 6 account states is 360
 *       cases, and with no I/O they run in milliseconds. A version that loaded its own data could not be
 *       enumerated like that, so it would be tested on the handful of cases someone thought of.</li>
 *   <li><b>The batch loader can hoist all the I/O.</b> A feed page loads relationships and settings once
 *       and then calls this 20 times, which is the only way applying the gate everywhere is affordable.</li>
 * </ol>
 *
 * <h2>Fail closed</h2>
 * Every path returns a decision; there is no path that returns null and no path that throws. Where a value
 * is missing or nonsensical the answer is deny. The one thing this class must never do is let an
 * unexpected state become an allow.
 */
@Component
public class VisibilityEvaluator {

    private static final Logger log = LoggerFactory.getLogger(VisibilityEvaluator.class);

    /**
     * Evaluates content visibility.
     *
     * @param viewer        the caller, possibly anonymous
     * @param author        the author's account facts, or null if the account could not be loaded
     * @param relationship  viewer-to-author relationship, already resolved
     * @param settings      the author's resolved settings
     * @param audience      the per-item audience the author chose
     * @param customMember  for {@link Audience#CUSTOM}, whether the viewer is on the item's list
     * @param deleted       whether the item itself is removed
     * @param notFoundCode  the resource's own not-found code, used for existence-hiding denials
     */
    public PrivacyDecision evaluateContent(NexoraPrincipal viewer,
                                           AccountDirectory.Account author,
                                           Relationship relationship,
                                           PrivacySettings settings,
                                           Audience audience,
                                           boolean customMember,
                                           boolean deleted,
                                           ErrorCode notFoundCode) {
        // Delegates with no label. Retained because most call sites have no label to pass and threading a
        // constant through them would be noise — and because leaving the shorter signature in place means
        // adding the label stage did not require touching every caller at once, which is how a large change to
        // the one class that must not be got wrong becomes reviewable.
        return evaluateContent(viewer, author, relationship, settings, audience, customMember, deleted,
                null, notFoundCode);
    }

    /**
     * Evaluates content visibility, including any safety label. No container gate.
     *
     * <p>Kept for the same reason as the overload above: a caller with nothing to say about a container should
     * not have to say {@link CommunityGate#NOT_APPLICABLE}, and preserving this signature meant adding the
     * container stage did not require touching every call site in one commit.
     */
    public PrivacyDecision evaluateContent(NexoraPrincipal viewer,
                                           AccountDirectory.Account author,
                                           Relationship relationship,
                                           PrivacySettings settings,
                                           Audience audience,
                                           boolean customMember,
                                           boolean deleted,
                                           com.nexora.privacy.api.ContentLabel label,
                                           ErrorCode notFoundCode) {
        return evaluateContent(viewer, author, relationship, settings, audience, customMember, deleted,
                label, com.nexora.privacy.api.CommunityGate.NOT_APPLICABLE, notFoundCode);
    }

    /**
     * Evaluates content visibility, including any safety label and any container gate.
     *
     * @param label the item's active safety label, or null when it has none. Passed in rather than looked up,
     *              because this class has no repositories on purpose — see the class comment
     * @param container whether the container the item lives in — a community — admits this viewer.
     *                  {@link com.nexora.privacy.api.CommunityGate#NOT_APPLICABLE} for an ordinary item.
     *                  Supplied rather than derived for the same reason as {@code label}: resolving it needs a
     *                  repository in another module
     */
    public PrivacyDecision evaluateContent(NexoraPrincipal viewer,
                                           AccountDirectory.Account author,
                                           Relationship relationship,
                                           PrivacySettings settings,
                                           Audience audience,
                                           boolean customMember,
                                           boolean deleted,
                                           com.nexora.privacy.api.ContentLabel label,
                                           com.nexora.privacy.api.CommunityGate container,
                                           ErrorCode notFoundCode) {
        try {
            // ---- 1. deleted ------------------------------------------------------------------
            if (deleted) {
                return PrivacyDecision.denyNotFound(notFoundCode,
                        PrivacyDecision.Rule.DELETED, "ITEM_DELETED");
            }

            // The author is always allowed to see their own content, whatever the audience says and
            // whatever state their account is in. Without this, a suspended user could not read their own
            // post in order to appeal a decision about it.
            boolean isAuthor = relationship != null && relationship.self();

            // ---- 2. block --------------------------------------------------------------------
            // Before every relational rule. A blocked viewer must not reach the content by any path,
            // including one where a later rule would have allowed it.
            if (!isAuthor && relationship != null && relationship.blocked()) {
                return PrivacyDecision.denyNotFound(notFoundCode,
                        PrivacyDecision.Rule.BLOCK, "BLOCKED_EITHER_DIRECTION");
            }

            // ---- 3. account state ------------------------------------------------------------
            if (author == null) {
                // Could not resolve the author. Fail closed: an unresolvable author is not a public one.
                return PrivacyDecision.denyNotFound(notFoundCode,
                        PrivacyDecision.Rule.ACCOUNT_STATE, "AUTHOR_UNRESOLVED");
            }
            if (!isAuthor && !author.state().isDiscoverable()) {
                return PrivacyDecision.denyNotFound(notFoundCode,
                        PrivacyDecision.Rule.ACCOUNT_STATE,
                        "AUTHOR_STATE_" + author.state().name());
            }

            if (isAuthor) {
                return PrivacyDecision.allow();
            }

            // ---- 4. container ----------------------------------------------------------------
            // After the author short-circuit, so an author keeps reading their own post in a community they
            // have since left or been removed from — those are their own words, and they may need them to
            // appeal. Before the audience because it is the coarser gate: a post in a community the viewer
            // cannot read is withheld whatever audience the author chose.
            //
            // The two compose and are never alternatives. That is the whole reason there is no
            // `Audience.COMMUNITY` value: as an audience it would *replace* the tier check, so a PUBLIC post
            // written into a RESTRICTED community would be world-readable — exactly the leak the community's
            // visibility rule exists to prevent. As a separate stage the narrower of the two always wins,
            // which is the only safe composition.
            //
            // Denies as not-found, never forbidden. The container has already decided how much to reveal
            // about itself: a private community answers 404 to non-members, so its posts must not answer 403
            // and confirm it exists.
            if (container != null && container.denies()) {
                return PrivacyDecision.denyNotFound(notFoundCode,
                        PrivacyDecision.Rule.CONTAINER, "CONTAINER_WITHHELD");
            }

            /*
             * 4b. The container's own authority, where it replaces the author's audience choice.
             *
             * Only ever CommunityGate.MODERATES, and only ever for a container's review queue. The author of an
             * item submitted for review chose to submit it; the audience they picked decides who reads it once
             * published, not whether the moderator who must publish or reject it may look at it.
             *
             * This is not a convenience. Without it the audience stage below filters held items out of the only
             * surface that can action them, so anything whose audience does not happen to admit the moderator is
             * held permanently and silently — the queue reads as empty rather than as broken. See
             * CommunityGate.MODERATES.
             *
             * Jumps to the label stage rather than returning allow(): a platform-level removal outranks a
             * container's moderator, so a post the safety system has hidden must not resurface in a community's
             * queue. Blocks and account state are already behind us and still applied.
             */
            if (container != null && container.supersedesAudience()) {
                return afterLabel(viewer, label, notFoundCode);
            }

            // ---- 5. audience -----------------------------------------------------------------
            if (audience == null) {
                return PrivacyDecision.denyNotFound(notFoundCode,
                        PrivacyDecision.Rule.AUDIENCE, "AUDIENCE_MISSING");
            }
            if (!audienceSatisfied(audience, relationship, customMember)) {
                return PrivacyDecision.denyNotFound(notFoundCode,
                        PrivacyDecision.Rule.AUDIENCE, "AUDIENCE_" + audience.name());
            }

            // ---- 6. setting ------------------------------------------------------------------
            // The narrower of audience and standing setting wins. This is what makes "I made my account
            // private" retroactively narrow old posts, while widening a setting never widens a post the
            // author chose to restrict.
            //
            // Applies to community posts too, and that is deliberate rather than overlooked: an author with a
            // FRIENDS ceiling who posts into a community is read by community members who are also friends.
            // The alternative — exempting community posts from the ceiling — would mean joining a community
            // silently widened every ceiling its members had set, which is a setting being overridden by
            // somebody else's action.
            PrivacyLevel ceiling = settings.level(PrivacySetting.POST_VISIBILITY_CEILING);
            if (!ceiling.satisfiedBy(relationship)) {
                return PrivacyDecision.denyNotFound(notFoundCode,
                        PrivacyDecision.Rule.SETTING, "CEILING_" + ceiling.name());
            }

            // ---- 7. mute / restrict ----------------------------------------------------------
            // Neither denies access. A mute shapes the muter's own feed and a restriction shapes
            // interaction, and a restricted viewer must not be able to detect the restriction — so
            // returning a denial here would break the feature by making it observable.

            // ---- 8. label --------------------------------------------------------------------
            return afterLabel(viewer, label, notFoundCode);

        } catch (RuntimeException e) {
            // Fail closed. An evaluator that throws must not become an allow, and it must be loud.
            log.error("Visibility evaluation failed for author={} audience={}; denying",
                    author == null ? null : author.userId(), audience, e);
            return PrivacyDecision.denyNotFound(notFoundCode,
                    PrivacyDecision.Rule.NONE, "EVALUATOR_ERROR");
        }
    }

    /**
     * The final stage: safety labels, and the viewer's own sensitive-content filter.
     *
     * <p>Extracted because two paths reach it — the ordinary one after the audience and ceiling stages, and a
     * container moderator's review read, which skips those two and must still not be handed content the safety
     * system has hidden. A platform-level removal outranks a community's moderator.
     *
     * <p>Last in the order, deliberately. A label adds friction or withholding on top of an otherwise-permitted
     * read rather than replacing the audience decision. Putting it earlier would let a label decide visibility
     * for content the viewer was never entitled to see anyway, which tells them it exists.
     */
    private PrivacyDecision afterLabel(NexoraPrincipal viewer,
                                       com.nexora.privacy.api.ContentLabel label,
                                       ErrorCode notFoundCode) {
        if (label != null && !label.isNone()) {
            if (label.hidesContent()) {
                // A removal, or containment pending review. 404 with the resource's own code, so a removed
                // post is indistinguishable from one that never existed — otherwise the label becomes a
                // way to confirm that content was moderated, which is the author's business and not a
                // stranger's.
                return PrivacyDecision.denyNotFound(notFoundCode,
                        PrivacyDecision.Rule.LABEL, "LABEL_HIDES_CONTENT");
            }
            if (label.requiresAdult()
                    && (viewer == null || viewer.isAnonymous() || viewer.ageBand().isMinor())) {
                // An anonymous viewer counts as not-an-adult here. We have no basis to believe otherwise,
                // and defaulting the unknown case to "adult" would make the gate trivially bypassable by
                // signing out.
                return PrivacyDecision.denyForbidden(ErrorCode.AGE_RESTRICTED,
                        PrivacyDecision.Rule.LABEL, "LABEL_AGE_RESTRICTED");
            }
            // An interstitial label does NOT deny. The viewer may click through, and the client renders the
            // warning from the label on the content itself. Denying here would remove the choice the
            // interstitial exists to offer.
        }

        // The account-level sensitive-content filter, which is the viewer's own setting rather than a
        // label on the content. Only meaningful alongside a label, so it is checked in the same stage:
        // a minor with the filter on is refused interstitial content that an adult would be offered.
        if (label != null && label.interstitial()
                && viewer != null && !viewer.isAnonymous() && viewer.ageBand().isMinor()) {
            return PrivacyDecision.denyForbidden(ErrorCode.AGE_RESTRICTED,
                    PrivacyDecision.Rule.LABEL, "SENSITIVE_FILTERED_FOR_MINOR");
        }

        return PrivacyDecision.allow();
    }

    /**
     * Evaluates whether a viewer may see an account's profile at all.
     *
     * <p>Same ordering, with {@code PROFILE_VISIBILITY} as the deciding setting and no per-item audience —
     * a profile has no author-chosen audience, only a standing rule.
     */
    public PrivacyDecision evaluateProfile(NexoraPrincipal viewer,
                                           AccountDirectory.Account target,
                                           Relationship relationship,
                                           PrivacySettings settings) {
        try {
            boolean isSelf = relationship != null && relationship.self();

            if (!isSelf && relationship != null && relationship.blocked()) {
                return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.BLOCK, "BLOCKED_EITHER_DIRECTION");
            }
            if (target == null) {
                return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.ACCOUNT_STATE, "TARGET_UNRESOLVED");
            }
            if (isSelf) {
                return PrivacyDecision.allow();
            }
            if (!target.state().isDiscoverable()) {
                // A deactivated or suspended account is not browsable by others. 404, not 403: whether
                // the account exists is not something a stranger gets to learn.
                return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.ACCOUNT_STATE, "STATE_" + target.state().name());
            }

            PrivacyLevel visibility = settings.level(PrivacySetting.PROFILE_VISIBILITY);
            if (!visibility.satisfiedBy(relationship)) {
                return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.SETTING, "PROFILE_VISIBILITY_" + visibility.name());
            }

            return PrivacyDecision.allow();

        } catch (RuntimeException e) {
            log.error("Profile visibility evaluation failed for target={}; denying",
                    target == null ? null : target.userId(), e);
            return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                    PrivacyDecision.Rule.NONE, "EVALUATOR_ERROR");
        }
    }

    /**
     * Is this account still reachable for an action it initiated?
     *
     * <p>{@link #evaluateProfile} minus its final step. Identical ordering — block, unresolved, self,
     * account state — and it deliberately does <b>not</b> consult {@code PROFILE_VISIBILITY}.
     *
     * <h2>Why the discretionary setting must not apply here</h2>
     * This answers a different question from "may I look at this person". It answers "may I complete
     * something this person asked me for", and the two diverge precisely because the request itself is an
     * act of disclosure: somebody who sends a friend request or asks to follow has already chosen to reveal
     * themselves to this specific account. Re-checking whether their standing profile setting would have
     * let a stranger see them contradicts the choice they just made.
     *
     * <p>Using {@code canViewProfile} for this was a real defect rather than a hypothetical one, and it
     * appeared in two places. An account whose {@code PROFILE_VISIBILITY} is {@code FRIENDS} could send
     * friend requests that <em>nobody could accept</em> — the accepter is not yet a friend, so the gate
     * denied with {@code USER_NOT_FOUND} and the friendship could never be formed. The same held for
     * approving a follow request. Both features were complete, correct, covered by their negative tests,
     * and unreachable.
     *
     * <p>What this still enforces is what the call sites actually wanted, and what their comments said they
     * wanted: a block applied while the request sat pending has to win, and a suspended, deactivated or
     * deleted account cannot be transacted with. Those are not discretionary preferences — they are the
     * conditions under which completing the action would be wrong regardless of what either party wants.
     *
     * @param relationship may be null; a null relationship grants nothing and blocks nothing
     */
    public PrivacyDecision evaluateReachability(NexoraPrincipal viewer,
                                                AccountDirectory.Account target,
                                                Relationship relationship) {
        try {
            boolean isSelf = relationship != null && relationship.self();

            // Block first, and before everything else, for the same reason evaluateProfile does it: no
            // later rule may override it.
            if (!isSelf && relationship != null && relationship.blocked()) {
                return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.BLOCK, "BLOCKED_EITHER_DIRECTION");
            }
            if (target == null) {
                return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.ACCOUNT_STATE, "TARGET_UNRESOLVED");
            }
            if (isSelf) {
                return PrivacyDecision.allow();
            }
            if (!target.state().isDiscoverable()) {
                return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.ACCOUNT_STATE, "STATE_" + target.state().name());
            }

            return PrivacyDecision.allow();

        } catch (RuntimeException e) {
            log.error("Reachability evaluation failed for target={}; denying",
                    target == null ? null : target.userId(), e);
            return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                    PrivacyDecision.Rule.NONE, "EVALUATOR_ERROR");
        }
    }

    /**
     * Evaluates a setting-gated interaction: comment, share, tag, mention, message.
     *
     * <p>Denies with {@code DENY_FORBIDDEN} and the caller's specific code. Hiding the resource would be
     * incoherent — the viewer is looking at it — so this is the one family of decisions that is honestly a
     * {@code 403}.
     */
    public PrivacyDecision evaluateInteraction(NexoraPrincipal viewer,
                                               AccountDirectory.Account target,
                                               Relationship relationship,
                                               PrivacySettings settings,
                                               PrivacySetting gate,
                                               ErrorCode denialCode) {
        try {
            if (relationship != null && relationship.self()) {
                return PrivacyDecision.allow();
            }
            if (relationship != null && relationship.blocked()) {
                // Reported as the resource being unavailable rather than as a refused interaction, so a
                // blocked viewer does not learn that they were blocked specifically.
                return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.BLOCK, "BLOCKED_EITHER_DIRECTION");
            }
            if (target == null) {
                return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.ACCOUNT_STATE, "TARGET_UNRESOLVED");
            }
            if (!target.state().isDiscoverable()) {
                return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.ACCOUNT_STATE, "STATE_" + target.state().name());
            }
            if (viewer == null || viewer.isAnonymous()) {
                // No interaction is available anonymously. A 401 is produced upstream by the endpoint
                // declaration; reaching here means a caller invoked the gate directly.
                return PrivacyDecision.denyForbidden(ErrorCode.UNAUTHENTICATED,
                        PrivacyDecision.Rule.SETTING, "ANONYMOUS");
            }

            PrivacyLevel level = settings.level(gate);
            if (!level.satisfiedBy(relationship)) {
                return PrivacyDecision.denyForbidden(denialCode,
                        PrivacyDecision.Rule.SETTING, gate.name() + "_" + level.name());
            }

            return PrivacyDecision.allow();

        } catch (RuntimeException e) {
            log.error("Interaction evaluation failed for gate={} target={}; denying",
                    gate, target == null ? null : target.userId(), e);
            return PrivacyDecision.denyForbidden(denialCode,
                    PrivacyDecision.Rule.NONE, "EVALUATOR_ERROR");
        }
    }

    /**
     * Whether a per-item audience admits this viewer.
     *
     * <p>{@code CUSTOM} is membership only and never falls back to a broader tier: an author who chose
     * "custom" and selected nobody meant nobody.
     */
    private static boolean audienceSatisfied(Audience audience, Relationship relationship,
                                             boolean customMember) {
        if (relationship == null || relationship.viewerId() == null) {
            return audience.reachableAnonymously();
        }
        return switch (audience) {
            case PUBLIC -> true;
            case FOLLOWERS -> relationship.viewerFollowsTarget();
            case FRIENDS -> relationship.friends();
            case CLOSE_FRIENDS -> relationship.targetListsViewerAsCloseFriend();
            case PRIVATE -> false;
            case CUSTOM -> customMember;
        };
    }

    /**
     * The narrower of an audience and a standing level.
     *
     * <p>Used by the composer to show the effective audience of a post before it is written, so a user
     * with a {@code FRIENDS} ceiling is not offered {@code PUBLIC} and then quietly overridden. Returns
     * the audience unchanged when the two are not comparable ({@code CUSTOM}), because a specific
     * allow-list is not wider or narrower than a tier — it is a different kind of thing, and it is still
     * subject to the ceiling at evaluation time.
     */
    public Audience effectiveAudience(Audience chosen, PrivacyLevel ceiling) {
        if (chosen == null) {
            return Audience.PRIVATE;
        }
        if (!chosen.isComparable()) {
            return chosen;
        }
        if (ceiling == PrivacyLevel.NO_ONE) {
            return Audience.PRIVATE;
        }
        if (chosen.breadth() <= ceiling.breadth()) {
            return chosen;
        }
        return switch (ceiling) {
            case EVERYONE -> chosen;
            case FOLLOWERS, FRIENDS_OF_FRIENDS -> Audience.FOLLOWERS;
            case FRIENDS -> Audience.FRIENDS;
            case CLOSE_FRIENDS -> Audience.CLOSE_FRIENDS;
            case NO_ONE -> Audience.PRIVATE;
        };
    }

    /** Convenience for a caller that has only ids and needs a denial. */
    public PrivacyDecision denyUnresolved(UUID targetId, ErrorCode notFoundCode) {
        log.debug("Denying visibility for unresolved target {}", targetId);
        return PrivacyDecision.denyNotFound(notFoundCode,
                PrivacyDecision.Rule.ACCOUNT_STATE, "TARGET_UNRESOLVED");
    }
}
