package com.nexora.moderation.domain;

import com.nexora.comments.api.CommentCaseSnapshots;
import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostCaseSnapshots;
import com.nexora.stories.api.StoryCaseSnapshots;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;

/**
 * Resolves a piece of content or an account for <b>staff</b>, without the privacy gate.
 *
 * <h2>The opposite of {@link ReportableTargetResolver}, on purpose</h2>
 * That resolver goes through the reporter's own view so a report cannot be used to learn that a friends-only post
 * exists. A reviewer is in the opposite position: they must see content the audience rule hides from the reporter
 * — a friends-only post, a removed one, an expired story — or they cannot decide. So this goes through the
 * {@code *CaseSnapshots} ports, which are deliberately ungated and whose javadoc names moderation as the caller that
 * gates them. The gate here is the route's case-scoped read permission, the per-type check in
 * {@link #requireTypePermission}, and a purpose-built audit row written by the caller in the same transaction.
 *
 * <h2>Messages are refused, always</h2>
 * The one route by which message content reaches staff is a participant's report opening a fixed evidence window
 * ({@code MessageAccess.evidenceFor}). A case-agnostic lookup — or a staff-raised case, which would have no
 * participant and so no window — would be a second route with none of that one's guards. {@code MESSAGE} is
 * therefore a {@code 403} here, not a {@code 404}: the refusal is about the type, not the id, and saying so is more
 * useful than pretending the message does not exist.
 */
@Component
public class StaffTargetResolver {

    /** The target types this surface understands, after normalisation. */
    public static final List<String> SUPPORTED = List.of("POST", "COMMENT", "STORY", "PAGE", "COMMUNITY", "PROFILE");

    private final PostCaseSnapshots posts;
    private final CommentCaseSnapshots comments;
    private final StoryCaseSnapshots stories;
    private final PageAccess pages;
    private final CommunityAccess communities;
    private final AccountDirectory accounts;

    public StaffTargetResolver(PostCaseSnapshots posts,
                               CommentCaseSnapshots comments,
                               StoryCaseSnapshots stories,
                               PageAccess pages,
                               CommunityAccess communities,
                               AccountDirectory accounts) {
        this.posts = posts;
        this.comments = comments;
        this.stories = stories;
        this.pages = pages;
        this.communities = communities;
        this.accounts = accounts;
    }

    /**
     * The canonical target type for a staff request.
     *
     * <p>{@code USER} is accepted as an alias for {@code PROFILE}, which is what cases and safety labels store for
     * an account target ({@code ReportableTargetResolver} maps it the same way).
     *
     * @throws NexoraException {@code FORBIDDEN} for {@code MESSAGE}; {@code VALIDATION_FAILED} for anything else
     *         this surface does not support
     */
    public static String normaliseType(String raw) {
        if (raw == null || raw.isBlank()) {
            throw NexoraException.validation("targetType", "REQUIRED", "Choose a target type.");
        }
        String type = raw.strip().toUpperCase(Locale.ROOT);
        if ("USER".equals(type)) {
            type = "PROFILE";
        }
        if ("MESSAGE".equals(type) || "CONVERSATION".equals(type)) {
            throw new NexoraException(ErrorCode.FORBIDDEN,
                    "Messages are only visible to staff inside a case opened from a participant's report.");
        }
        if (!SUPPORTED.contains(type)) {
            throw NexoraException.validation("targetType", "UNSUPPORTED",
                    "Supported target types: POST, COMMENT, STORY, PAGE, COMMUNITY, USER.");
        }
        return type;
    }

    /**
     * The per-type permission on top of the route's {@code posts:post:read:case}.
     *
     * <p>A route's annotation is fixed and this one serves six types. Posts, comments and stories are covered by the
     * route permission (stories and comments ride the {@code posts} content domain in {@code RBAC_MATRIX.md}); a
     * page, a community and an account each have their own staff read, and a caller lacking it is refused here
     * rather than served because it happened to hold the post permission.
     */
    public static void requireTypePermission(NexoraPrincipal actor, String type) {
        String needed = switch (type) {
            case "PAGE" -> com.nexora.platform.security.Permission.PAGES_PAGE_READ;
            case "COMMUNITY" -> com.nexora.platform.security.Permission.COMMUNITIES_COMMUNITY_READ;
            case "PROFILE" -> com.nexora.platform.security.Permission.ADMIN_USER_READ;
            default -> null;
        };
        if (needed != null && !actor.hasPermission(needed)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
    }

    /**
     * Resolves the target.
     *
     * @param type already normalised by {@link #normaliseType}
     * @return empty when nothing with that id exists (or, for a page, when it is a draft or deleted — the only read
     *         {@code PageAccess} offers)
     */
    public Optional<Resolved> resolve(String type, UUID id) {
        if (id == null) {
            return Optional.empty();
        }
        return switch (type) {
            case "POST" -> posts.postSnapshot(id)
                    .map(s -> new Resolved(type, id, s.authorId(), s, List.of("body", "mediaAssetIds")));
            case "COMMENT" -> comments.commentSnapshot(id)
                    .map(s -> new Resolved(type, id, s.authorId(), s, List.of("body")));
            case "STORY" -> stories.storySnapshot(id)
                    .map(s -> new Resolved(type, id, s.authorId(), s, List.of("textBody", "mediaAssetId")));
            case "PAGE" -> pages.summary(id)
                    .map(s -> new Resolved(type, id, s.ownerUserId(), s, List.of("name", "category")));
            case "COMMUNITY" -> communities.summary(id)
                    .map(s -> new Resolved(type, id, s.ownerId(), s, List.of("name", "visibility")));
            case "PROFILE" -> accounts.findById(id)
                    .map(a -> new Resolved(type, id, a.userId(),
                            new AccountFacts(a.userId(), a.handle(), a.displayName(),
                                    a.state() == null ? null : a.state().name(), a.staff()),
                            List.of("handle", "displayName", "state")));
            default -> Optional.empty();
        };
    }

    /**
     * @param ownerId        the account behind the target — the case subject
     * @param content        the type-specific snapshot. Serialised as-is; each snapshot's {@code toString} omits the
     *                       body, so it cannot reach a log line by accident
     * @param fieldsAccessed the content fields a reader is shown, for the audit row's {@code fields_accessed}
     */
    public record Resolved(String type, UUID id, UUID ownerId, Object content, List<String> fieldsAccessed) {
        @Override
        public String toString() {
            return "Resolved[%s/%s]".formatted(type, id);
        }
    }

    /**
     * What a reviewer sees about an account target.
     *
     * <p>Handle, name and state — what the profile shows plus whether it is currently restricted. Deliberately not
     * the age band, region, country or contact points that {@code AccountDirectory.Account} also carries: those are
     * behind {@code users:pii:read:case} and {@code admin:user:contact:read:case}, not behind a content read.
     */
    public record AccountFacts(UUID userId, String handle, String displayName, String state, boolean staff) {
    }
}
