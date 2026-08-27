package com.nexora.privacy.api;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.Relationship;

import java.util.Collection;
import java.util.Map;
import java.util.UUID;

/**
 * THE visibility evaluator. One implementation, called by every read path.
 *
 * <p>There is exactly one of these in the codebase, and that is the single most important structural
 * decision in the privacy design. The alternative — each surface deciding for itself whether a viewer may
 * see something — does not fail loudly. It fails by <em>drift</em>: the feed gets a fix that the profile
 * page does not, search grows an exception nobody remembers, and eighteen months later there are eleven
 * subtly different answers to "can A see B's post" and no way to enumerate them. An architecture test
 * asserts that no other class performs a visibility check.
 *
 * <h2>Evaluation order, which is normative</h2>
 * <ol>
 *   <li><b>Deleted</b> — nothing can resurrect removed content.</li>
 *   <li><b>Block</b> — bidirectional, and before every relational rule so nothing later can override it.
 *       A blocked viewer must not be able to reach content through <i>any</i> path, including one where a
 *       later rule would have said yes.</li>
 *   <li><b>Account state</b> — suspended, banned, deactivated, deleted.</li>
 *   <li><b>Audience</b> — the per-item choice the author made.</li>
 *   <li><b>Setting</b> — the author's standing rule. <b>Narrower of audience and setting wins.</b></li>
 *   <li><b>Mute / restrict</b> — shape distribution and interaction, never access, and never observably.</li>
 *   <li><b>Label</b> — safety labels and age gates.</li>
 * </ol>
 *
 * <p>The order changes the <em>reported reason</em> rather than the outcome, and that is why it is
 * tested. During an incident the reason is the signal: a spike of denials attributed to
 * {@code AUDIENCE} when the cause is {@code ACCOUNT_STATE} sends an engineer to the wrong place.
 *
 * <h2>Fail closed, always</h2>
 * Any exception inside an evaluation is a denial. Not a log line and an allow; not a cached previous
 * answer. If the evaluator cannot decide, the answer is no.
 */
public interface PrivacyDecisionService {

    /**
     * May the viewer see this account's profile at all?
     *
     * <p>Denies with {@code USER_NOT_FOUND} rather than {@code FORBIDDEN}: whether an account exists is
     * itself private when its owner has made it so.
     */
    PrivacyDecision canViewProfile(NexoraPrincipal viewer, UUID targetUserId);

    /**
     * May the viewer see a specific field of a profile?
     *
     * <p>Separate from {@link #canViewProfile} because visibility is per-field: a profile can be public
     * while its location is followers-only. Returning the whole profile or nothing would force the product
     * into a coarseness users notice.
     */
    PrivacyDecision canViewProfileField(NexoraPrincipal viewer, UUID targetUserId,
                                        PrivacySetting field);

    /**
     * May the viewer see an item with this audience, authored by this account?
     *
     * <p>The general content gate. {@code notFoundCode} is the resource's own not-found code so a denial
     * is indistinguishable from an absent resource.
     */
    PrivacyDecision canViewContent(NexoraPrincipal viewer,
                                   UUID authorId,
                                   Audience audience,
                                   com.nexora.platform.error.ErrorCode notFoundCode);

    /**
     * Batch form for list surfaces.
     *
     * <p>Resolves every author's relationship and settings in a fixed number of queries and returns a
     * decision per author. This is what makes applying the gate to a whole feed page affordable.
     *
     * <p>Every id in {@code authorIds} appears in the result. An id that could not be resolved maps to a
     * denial, never to a missing entry.
     */
    Map<UUID, PrivacyDecision> canViewContentBatch(NexoraPrincipal viewer,
                                                   Map<UUID, Audience> authorAudiences,
                                                   com.nexora.platform.error.ErrorCode notFoundCode);

    /**
     * May the viewer perform an interaction gated by an account-level setting?
     *
     * <p>Comment, share, tag, mention, message, add-to-group. Denies with {@code DENY_FORBIDDEN} and a
     * specific code, because the viewer can already see the thing — hiding it now would be incoherent.
     */
    PrivacyDecision canInteract(NexoraPrincipal viewer, UUID targetUserId, PrivacySetting gate,
                                com.nexora.platform.error.ErrorCode denialCode);

    /** May the viewer see one of the target's graph lists? */
    PrivacyDecision canViewGraphList(NexoraPrincipal viewer, UUID targetUserId,
                                     PrivacySetting listSetting);

    /**
     * Resolved settings for an account, defaults filled in.
     *
     * <p>Exposed because a few callers legitimately need the value rather than a decision — the composer
     * needs the default post audience, the sitemap needs the indexing flag.
     */
    PrivacySettings settingsOf(UUID userId);

    /** Batch settings load, for list surfaces. */
    Map<UUID, PrivacySettings> settingsOf(Collection<UUID> userIds);

    /**
     * The relationship the evaluator used.
     *
     * <p>Exposed so a projection can render "Friends" or "Follows you" without asking the graph a second
     * time for something the gate has already loaded.
     */
    Relationship relationshipFor(NexoraPrincipal viewer, UUID targetUserId);
}
