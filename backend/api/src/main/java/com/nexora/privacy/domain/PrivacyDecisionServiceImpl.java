package com.nexora.privacy.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.infrastructure.PrivacySettingsRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.domain.SocialGraphService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Loads what the evaluator needs, then calls it.
 *
 * <p>The split is the point: this class does I/O and no reasoning, {@link VisibilityEvaluator} does
 * reasoning and no I/O. That keeps the algorithm exhaustively testable without a database, and it keeps
 * the query count in one place where it can be measured.
 *
 * <h2>Query budget</h2>
 * A single decision costs at most four queries: relationship (which is itself a batch of six for one id),
 * account, settings, and — only when {@code FRIENDS_OF_FRIENDS} is the deciding rule — a mutual-friend
 * intersection. The batch form costs the same fixed number for a whole page, which is what
 * {@code QueryCountAssertion} pins at six for a 20-item feed page.
 */
@Service
public class PrivacyDecisionServiceImpl implements PrivacyDecisionService {

    private static final Logger log = LoggerFactory.getLogger(PrivacyDecisionServiceImpl.class);

    private final SocialGraphService socialGraph;
    private final AccountDirectory accounts;
    private final PrivacySettingsRepository settingsRepository;
    private final PrivacySettingsCodec codec;
    private final VisibilityEvaluator evaluator;

    public PrivacyDecisionServiceImpl(SocialGraphService socialGraph,
                                      AccountDirectory accounts,
                                      PrivacySettingsRepository settingsRepository,
                                      PrivacySettingsCodec codec,
                                      VisibilityEvaluator evaluator) {
        this.socialGraph = socialGraph;
        this.accounts = accounts;
        this.settingsRepository = settingsRepository;
        this.codec = codec;
        this.evaluator = evaluator;
    }

    // ------------------------------------------------------------------ profile

    @Override
    @Transactional(readOnly = true)
    public PrivacyDecision canViewProfile(NexoraPrincipal viewer, UUID targetUserId) {
        UUID viewerId = viewerId(viewer);
        Optional<AccountDirectory.Account> target = accounts.findById(targetUserId);
        if (target.isEmpty()) {
            return evaluator.denyUnresolved(targetUserId, ErrorCode.USER_NOT_FOUND);
        }

        Relationship relationship = socialGraph.relationship(viewerId, targetUserId);
        PrivacySettings settings = settingsOf(targetUserId);

        // Only pay for the mutual-friend intersection when the deciding setting needs it.
        relationship = enrichIfNeeded(relationship,
                settings.level(PrivacySetting.PROFILE_VISIBILITY));

        return evaluator.evaluateProfile(viewer, target.get(), relationship, settings);
    }

    /**
     * Batch profile gate.
     *
     * <p>Three round trips for the whole page — relationships (six queries inside), accounts, settings —
     * then one in-memory evaluation per id. Mirrors {@link #canViewContentBatch} deliberately: the two
     * should be readable side by side, because a divergence between them is how a profile becomes visible
     * on a surface where its posts are not.
     *
     * <p>The one residual per-id cost is {@link #enrichIfNeeded}, which issues a mutual-friend
     * intersection for each target whose {@code PROFILE_VISIBILITY} is {@code FRIENDS_OF_FRIENDS}. That is
     * the same tradeoff {@code canViewContentBatch} already makes and it is bounded by the page size
     * rather than unbounded, but it is not free — a page consisting entirely of friends-of-friends
     * accounts costs one extra query per row. Worth revisiting with a batched intersection if such pages
     * turn out to be common; not worth pre-optimising for a level most accounts never select.
     */
    @Override
    @Transactional(readOnly = true)
    public Map<UUID, PrivacyDecision> canViewProfileBatch(NexoraPrincipal viewer,
                                                          Collection<UUID> targetUserIds) {
        if (targetUserIds == null || targetUserIds.isEmpty()) {
            return Map.of();
        }

        UUID viewerId = viewerId(viewer);
        Set<UUID> ids = new LinkedHashSet<>(targetUserIds);

        Map<UUID, Relationship> relationships = socialGraph.relationships(viewerId, ids);
        Map<UUID, AccountDirectory.Account> targets = accounts.findAllById(ids).stream()
                .collect(java.util.stream.Collectors.toMap(
                        AccountDirectory.Account::userId, account -> account));
        Map<UUID, PrivacySettings> settings = settingsOf(ids);

        Map<UUID, PrivacyDecision> decisions = new HashMap<>(ids.size());
        for (UUID id : ids) {
            AccountDirectory.Account target = targets.get(id);
            if (target == null) {
                // An id with no account. Denied as not-found, identically to one the viewer may not
                // see — a caller must not be able to tell a deleted account from a hidden one.
                decisions.put(id, evaluator.denyUnresolved(id, ErrorCode.USER_NOT_FOUND));
                continue;
            }

            PrivacySettings targetSettings =
                    settings.getOrDefault(id, PrivacySettings.failClosed(id));
            Relationship relationship = relationships.getOrDefault(
                    id, Relationship.none(viewerId, id));

            relationship = enrichIfNeeded(relationship,
                    targetSettings.level(PrivacySetting.PROFILE_VISIBILITY));

            decisions.put(id, evaluator.evaluateProfile(viewer, target, relationship, targetSettings));
        }

        return Map.copyOf(decisions);
    }

    /**
     * Reachability for a mutual action the target initiated.
     *
     * <p>Two queries — account and relationship — and no settings load at all, because no discretionary
     * setting participates in this decision. That absence is the point; see
     * {@link VisibilityEvaluator#evaluateReachability}.
     */
    @Override
    @Transactional(readOnly = true)
    public PrivacyDecision canCompleteMutualAction(NexoraPrincipal viewer, UUID targetUserId) {
        UUID viewerId = viewerId(viewer);
        Optional<AccountDirectory.Account> target = accounts.findById(targetUserId);
        if (target.isEmpty()) {
            return evaluator.denyUnresolved(targetUserId, ErrorCode.USER_NOT_FOUND);
        }

        // No enrichIfNeeded: the mutual-friend count only ever feeds FRIENDS_OF_FRIENDS, and no level is
        // consulted here.
        Relationship relationship = socialGraph.relationship(viewerId, targetUserId);
        return evaluator.evaluateReachability(viewer, target.get(), relationship);
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, PrivacyDecision> canCompleteMutualActionBatch(NexoraPrincipal viewer,
                                                                 Collection<UUID> targetUserIds) {
        if (targetUserIds == null || targetUserIds.isEmpty()) return Map.of();
        Set<UUID> ids = new LinkedHashSet<>(targetUserIds);
        ids.remove(null);
        if (ids.isEmpty()) return Map.of();
        UUID viewerId = viewerId(viewer);
        Map<UUID, Relationship> relationships = socialGraph.relationships(viewerId, ids);
        Map<UUID, AccountDirectory.Account> targets = accounts.findAllById(ids).stream()
                .collect(java.util.stream.Collectors.toMap(AccountDirectory.Account::userId, account -> account));
        Map<UUID, PrivacyDecision> result = new HashMap<>(ids.size());
        for (UUID id : ids) {
            AccountDirectory.Account target = targets.get(id);
            if (target == null) {
                result.put(id, evaluator.denyUnresolved(id, ErrorCode.USER_NOT_FOUND));
                continue;
            }
            Relationship relationship = relationships == null ? null : relationships.get(id);
            if (relationship == null || !id.equals(relationship.targetId())
                    || !java.util.Objects.equals(viewerId, relationship.viewerId())) {
                // Unlike an ordinary NONE relationship, an incomplete dependency snapshot proves nothing.
                result.put(id, PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.NONE, "RELATIONSHIP_UNRESOLVED"));
                continue;
            }
            result.put(id, evaluator.evaluateReachability(viewer, target, relationship));
        }
        return Map.copyOf(result);
    }

    @Override
    @Transactional(readOnly = true)
    public PrivacyDecision canViewProfileField(NexoraPrincipal viewer, UUID targetUserId,
                                               PrivacySetting field) {
        // The profile gate first. A field can never be visible on a profile the viewer cannot see at all,
        // and checking the field alone would leak a bio from a private account.
        PrivacyDecision profile = canViewProfile(viewer, targetUserId);
        if (profile.isDenied()) {
            return profile;
        }

        UUID viewerId = viewerId(viewer);
        if (viewerId != null && viewerId.equals(targetUserId)) {
            return PrivacyDecision.allow();
        }

        PrivacySettings settings = settingsOf(targetUserId);
        PrivacyLevel level = settings.level(field);
        Relationship relationship =
                enrichIfNeeded(socialGraph.relationship(viewerId, targetUserId), level);

        if (!level.satisfiedBy(relationship)) {
            // A hidden field is omitted from the response rather than turning the whole read into an
            // error, so this is a not-found for the field, not for the profile.
            return PrivacyDecision.denyNotFound(ErrorCode.NOT_FOUND,
                    PrivacyDecision.Rule.SETTING, field.name() + "_" + level.name());
        }
        return PrivacyDecision.allow();
    }

    // ------------------------------------------------------------------ content

    @Override
    @Transactional(readOnly = true)
    public PrivacyDecision canViewContent(NexoraPrincipal viewer, UUID authorId, Audience audience,
                                          ErrorCode notFoundCode) {
        return canViewContent(viewer, authorId, audience, false, null, notFoundCode);
    }

    /**
     * The full single-item content gate, with the two inputs this module cannot resolve for itself.
     *
     * <p>Added so a module can apply the label stage without importing {@link VisibilityEvaluator}. Before it
     * existed there were two options for a new content type — reach past this port into the evaluator, making a
     * fourth place that decides what a viewer may see, or skip the label stage and let a moderated item stay
     * readable. {@code ModuleBoundaryArchTest.onlyKnownCallersReachTheEvaluator} refused the first, which is how
     * this overload came to exist rather than a fourth caller.
     *
     * @param customMember for {@link Audience#CUSTOM}, whether the viewer is on the item's list. The list lives in
     *                     the owning module's own table, so only the caller can answer
     * @param label        the item's active safety label, or null. Supplied rather than looked up because this
     *                     module must not import {@code moderation} — report intake gates its target through this
     *                     service, so the reverse import would be a cycle
     */
    @Override
    @Transactional(readOnly = true)
    public PrivacyDecision canViewContent(NexoraPrincipal viewer, UUID authorId, Audience audience,
                                          boolean customMember,
                                          com.nexora.privacy.api.ContentLabel label,
                                          ErrorCode notFoundCode) {
        UUID viewerId = viewerId(viewer);
        Optional<AccountDirectory.Account> author = accounts.findById(authorId);
        if (author.isEmpty()) {
            return evaluator.denyUnresolved(authorId, notFoundCode);
        }

        PrivacySettings settings = settingsOf(authorId);
        Relationship relationship = enrichIfNeeded(
                socialGraph.relationship(viewerId, authorId),
                settings.level(PrivacySetting.POST_VISIBILITY_CEILING));

        return evaluator.evaluateContent(viewer, author.get(), relationship, settings, audience,
                customMember, false, label, notFoundCode);
    }

    /**
     * Batch content gate.
     *
     * <p>Three round trips for the whole page — relationships (six queries inside), accounts, settings —
     * then one in-memory evaluation per author.
     */
    @Override
    @Transactional(readOnly = true)
    public Map<UUID, PrivacyDecision> canViewContentBatch(NexoraPrincipal viewer,
                                                          Map<UUID, Audience> authorAudiences,
                                                          ErrorCode notFoundCode) {
        if (authorAudiences == null || authorAudiences.isEmpty()) {
            return Map.of();
        }

        UUID viewerId = viewerId(viewer);
        Set<UUID> authorIds = new LinkedHashSet<>(authorAudiences.keySet());

        Map<UUID, Relationship> relationships = socialGraph.relationships(viewerId, authorIds);
        Map<UUID, AccountDirectory.Account> authors = accounts.findAllById(authorIds).stream()
                .collect(java.util.stream.Collectors.toMap(
                        AccountDirectory.Account::userId, account -> account));
        Map<UUID, PrivacySettings> settings = settingsOf(authorIds);

        Map<UUID, PrivacyDecision> decisions = new HashMap<>(authorIds.size());
        for (UUID authorId : authorIds) {
            AccountDirectory.Account author = authors.get(authorId);
            PrivacySettings authorSettings =
                    settings.getOrDefault(authorId, PrivacySettings.failClosed(authorId));
            Relationship relationship = relationships.getOrDefault(
                    authorId, Relationship.none(viewerId, authorId));

            relationship = enrichIfNeeded(relationship,
                    authorSettings.level(PrivacySetting.POST_VISIBILITY_CEILING));

            decisions.put(authorId, evaluator.evaluateContent(
                    viewer, author, relationship, authorSettings,
                    authorAudiences.get(authorId), false, false, notFoundCode));
        }

        return Map.copyOf(decisions);
    }

    // ------------------------------------------------------------------ interaction

    @Override
    @Transactional(readOnly = true)
    public PrivacyDecision canInteract(NexoraPrincipal viewer, UUID targetUserId,
                                       PrivacySetting gate, ErrorCode denialCode) {
        UUID viewerId = viewerId(viewer);
        Optional<AccountDirectory.Account> target = accounts.findById(targetUserId);
        if (target.isEmpty()) {
            return evaluator.denyUnresolved(targetUserId, ErrorCode.USER_NOT_FOUND);
        }

        PrivacySettings settings = settingsOf(targetUserId);
        Relationship relationship = enrichIfNeeded(
                socialGraph.relationship(viewerId, targetUserId), settings.level(gate));

        return evaluator.evaluateInteraction(viewer, target.get(), relationship, settings, gate,
                denialCode);
    }

    @Override
    @Transactional(readOnly = true)
    public PrivacyDecision canViewGraphList(NexoraPrincipal viewer, UUID targetUserId,
                                            PrivacySetting listSetting) {
        // The list-specific denial codes are distinct from a generic 403 because the client shows a
        // different, non-alarming message for each ("This person's friends list is private").
        ErrorCode code = switch (listSetting) {
            case FRIENDS_LIST_VISIBILITY -> ErrorCode.FRIENDS_LIST_PRIVATE;
            case FOLLOWING_LIST_VISIBILITY -> ErrorCode.FOLLOWING_LIST_PRIVATE;
            case FOLLOWERS_LIST_VISIBILITY -> ErrorCode.FOLLOWERS_LIST_PRIVATE;
            case PROFILE_COMMUNITIES_VISIBILITY -> ErrorCode.COMMUNITIES_LIST_PRIVATE;
            default -> ErrorCode.FORBIDDEN;
        };

        PrivacyDecision profile = canViewProfile(viewer, targetUserId);
        if (profile.isDenied()) {
            return profile;
        }
        return canInteract(viewer, targetUserId, listSetting, code);
    }

    // ------------------------------------------------------------------ settings

    @Override
    @Transactional(readOnly = true)
    public PrivacySettings settingsOf(UUID userId) {
        boolean minor = isMinor(userId);
        return settingsRepository.findById(userId)
                .map(row -> codec.decode(userId, row.getSettings(), row.getExplicitKeys(), minor))
                .orElseGet(() -> {
                    // No row means the account has never changed anything, which is a normal state and
                    // not an error. Defaults, not fail-closed.
                    log.trace("No stored privacy settings for {}; using defaults", userId);
                    return PrivacySettings.defaults(userId, minor);
                });
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, PrivacySettings> settingsOf(Collection<UUID> userIds) {
        if (userIds == null || userIds.isEmpty()) {
            return Map.of();
        }
        Set<UUID> ids = new LinkedHashSet<>(userIds);

        Map<UUID, Boolean> minors = accounts.findAllById(ids).stream()
                .collect(java.util.stream.Collectors.toMap(
                        AccountDirectory.Account::userId,
                        account -> account.ageBand().isMinor()));

        Map<UUID, PrivacySettings> resolved = new HashMap<>(ids.size());
        List<com.nexora.privacy.domain.PrivacySettingsEntity> rows =
                settingsRepository.findAllByUserIdIn(ids);

        for (com.nexora.privacy.domain.PrivacySettingsEntity row : rows) {
            boolean minor = minors.getOrDefault(row.getUserId(), Boolean.TRUE);
            resolved.put(row.getUserId(),
                    codec.decode(row.getUserId(), row.getSettings(), row.getExplicitKeys(), minor));
        }
        for (UUID id : ids) {
            // Unknown age resolves to minor, which selects the tighter defaults. The protective
            // direction when we do not know.
            resolved.computeIfAbsent(id,
                    key -> PrivacySettings.defaults(key, minors.getOrDefault(key, Boolean.TRUE)));
        }
        return Map.copyOf(resolved);
    }

    @Override
    @Transactional(readOnly = true)
    public Relationship relationshipFor(NexoraPrincipal viewer, UUID targetUserId) {
        return socialGraph.relationship(viewerId(viewer), targetUserId);
    }

    // ------------------------------------------------------------------ helpers

    /**
     * Fills in the mutual-friend count only when the deciding level needs it.
     *
     * <p>{@code FRIENDS_OF_FRIENDS} is the only level that requires an intersection, and it is
     * comparatively rare. Computing it unconditionally would add a set intersection to every profile read
     * in the product for a rule that most accounts never use.
     */
    private Relationship enrichIfNeeded(Relationship relationship, PrivacyLevel level) {
        if (level == null || !level.requiresMutualFriendCount()) {
            return relationship;
        }
        return socialGraph.withMutualFriendCount(relationship);
    }

    private boolean isMinor(UUID userId) {
        return accounts.findById(userId)
                .map(account -> account.ageBand().isMinor())
                // Unknown means minor: the protective reading.
                .orElse(true);
    }

    private static UUID viewerId(NexoraPrincipal viewer) {
        return viewer == null || viewer.isAnonymous() ? null : viewer.userId();
    }
}
