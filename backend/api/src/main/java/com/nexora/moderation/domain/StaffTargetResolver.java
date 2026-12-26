package com.nexora.moderation.domain;

import com.nexora.comments.api.CommentCaseSnapshots;
import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaCaseSnapshots;
import com.nexora.media.api.MediaView;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.posts.api.PostCaseSnapshots;
import com.nexora.shortvideo.api.ShortVideoAccess;
import com.nexora.stories.api.StoryCaseSnapshots;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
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
 * <h2>Context and media, in {@link #describe}</h2>
 * A comment read alone is routinely misread, so a comment comes with the post it is on, the comment it replies to,
 * and how deep in the thread it sits; a repost or quote comes with the original. Media renders through
 * {@link MediaAccess#renderAll} — the ordinary short-lived signed URLs — and only for a caller holding
 * {@code media:asset:read:case}; without it the snapshot says media was withheld rather than pretending there was
 * none. Every context and media field shown is added to the audit row's {@code fields_accessed}.
 *
 * <h2>Short videos and media assets are lookup-only</h2>
 * A short video is a surface over a companion post, so it resolves to that post (the video's own facts alongside).
 * A media asset resolves to its upload facts and its rendering. Both are accepted by the content lookup
 * ({@link #normaliseLookupType}) and not by a staff-raised case ({@link #normaliseType}): cases are opened on the post
 * a video or an image belongs to, which is also what users report.
 *
 * <h2>Messages are refused, always</h2>
 * The one route by which message content reaches staff is a participant's report on a message, read by the
 * reviewer holding that case ({@code CaseMessageService}). A case-agnostic lookup — or a staff-raised case, which
 * would have no participant and so no report — would be a second route with none of that one's guards.
 * {@code MESSAGE} is therefore a {@code 403} here, not a {@code 404}: the refusal is about the type, not the id, and
 * saying so is more useful than pretending the message does not exist.
 */
@Component
public class StaffTargetResolver {

    /** The target types a staff-raised case accepts, after normalisation. */
    public static final List<String> SUPPORTED = List.of("POST", "COMMENT", "STORY", "PAGE", "COMMUNITY", "PROFILE");

    /** The target types the content lookup accepts: {@link #SUPPORTED} plus the lookup-only ones. */
    public static final List<String> LOOKUP_SUPPORTED = List.of(
            "POST", "COMMENT", "STORY", "SHORT_VIDEO", "MEDIA", "PAGE", "COMMUNITY", "PROFILE");

    /** How far up a reply chain {@link #describe} walks. Deeper than any thread the product renders nested. */
    static final int MAX_THREAD_WALK = 10;

    private final PostCaseSnapshots posts;
    private final CommentCaseSnapshots comments;
    private final StoryCaseSnapshots stories;
    private final PageAccess pages;
    private final CommunityAccess communities;
    private final AccountDirectory accounts;
    private final ShortVideoAccess shortVideos;
    private final MediaCaseSnapshots mediaSnapshots;
    private final MediaAccess media;

    public StaffTargetResolver(PostCaseSnapshots posts,
                               CommentCaseSnapshots comments,
                               StoryCaseSnapshots stories,
                               PageAccess pages,
                               CommunityAccess communities,
                               AccountDirectory accounts,
                               ShortVideoAccess shortVideos,
                               MediaCaseSnapshots mediaSnapshots,
                               MediaAccess media) {
        this.posts = posts;
        this.comments = comments;
        this.stories = stories;
        this.pages = pages;
        this.communities = communities;
        this.accounts = accounts;
        this.shortVideos = shortVideos;
        this.mediaSnapshots = mediaSnapshots;
        this.media = media;
    }

    /**
     * The canonical target type for a staff-raised case.
     *
     * <p>{@code USER} is accepted as an alias for {@code PROFILE}, which is what cases and safety labels store for
     * an account target ({@code ReportableTargetResolver} maps it the same way).
     *
     * @throws NexoraException {@code FORBIDDEN} for {@code MESSAGE}; {@code VALIDATION_FAILED} for anything else
     *         this surface does not support
     */
    public static String normaliseType(String raw) {
        String type = canonical(raw);
        if (!SUPPORTED.contains(type)) {
            throw NexoraException.validation("targetType", "UNSUPPORTED",
                    "Supported target types: POST, COMMENT, STORY, PAGE, COMMUNITY, USER.");
        }
        return type;
    }

    /**
     * The canonical target type for the content lookup: {@link #normaliseType} plus {@code SHORT_VIDEO} and
     * {@code MEDIA}.
     */
    public static String normaliseLookupType(String raw) {
        String type = canonical(raw);
        if (!LOOKUP_SUPPORTED.contains(type)) {
            throw NexoraException.validation("targetType", "UNSUPPORTED",
                    "Supported target types: POST, COMMENT, STORY, SHORT_VIDEO, MEDIA, PAGE, COMMUNITY, USER.");
        }
        return type;
    }

    private static String canonical(String raw) {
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
        return type;
    }

    /**
     * The per-type permission on top of the route's {@code posts:post:read:case}.
     *
     * <p>A route's annotation is fixed and this one serves eight types. Posts, comments, stories and short videos
     * are covered by the route permission (they ride the {@code posts} content domain in {@code RBAC_MATRIX.md}); a
     * media asset, a page, a community and an account each have their own staff read, and a caller lacking it is
     * refused here rather than served because it happened to hold the post permission.
     */
    public static void requireTypePermission(NexoraPrincipal actor, String type) {
        String needed = switch (type) {
            case "MEDIA" -> Permission.MEDIA_ASSET_READ_CASE;
            case "PAGE" -> Permission.PAGES_PAGE_READ;
            case "COMMUNITY" -> Permission.COMMUNITIES_COMMUNITY_READ;
            case "PROFILE" -> Permission.ADMIN_USER_READ;
            default -> null;
        };
        if (needed != null && !actor.hasPermission(needed)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
    }

    /**
     * Resolves the target.
     *
     * @param type already normalised by {@link #normaliseType} or {@link #normaliseLookupType}
     * @return empty when nothing with that id exists (or, for a page, when it is a draft or deleted — the only read
     *         {@code PageAccess} offers; for a short video, when it is deleted)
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
            case "SHORT_VIDEO" -> shortVideos.summary(id).map(video -> new Resolved(type, id, video.authorId(),
                    new ShortVideoFacts(video.itemId(), video.postId(), video.authorId(), video.audience(),
                            video.durationMs(), video.viewCount(), video.createdAt(),
                            video.postId() == null ? null : posts.postSnapshot(video.postId()).orElse(null)),
                    List.of("durationMs", "audience", "companionPost.body", "companionPost.mediaAssetIds")));
            case "MEDIA" -> mediaSnapshots.assetSnapshot(id)
                    .map(s -> new Resolved(type, id, s.ownerId(), s,
                            List.of("kind", "status", "altText", "attachedTo")));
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
     * The surrounding context and the rendered media for a resolved target, for the reader.
     *
     * <p>Media is rendered only for a caller holding {@code media:asset:read:case}. The returned
     * {@link Details#fieldsAccessed} names every context and media field included, for the audit row.
     */
    public Details describe(NexoraPrincipal viewer, Resolved resolved) {
        List<String> fields = new ArrayList<>();
        ContentContext context = switch (resolved.content()) {
            case CommentCaseSnapshots.Snapshot comment -> commentContext(comment, fields);
            case PostCaseSnapshots.Snapshot post when post.originalPostId() != null -> {
                PostCaseSnapshots.Snapshot original = posts.postSnapshot(post.originalPostId()).orElse(null);
                if (original != null) {
                    fields.add("context.originalPost.body");
                }
                yield new ContentContext(null, null, null, false, original);
            }
            case null, default -> ContentContext.NONE;
        };

        List<UUID> mediaIds = mediaIdsOf(resolved.content());
        if (mediaIds.isEmpty()) {
            return new Details(context, List.of(), false, List.copyOf(fields));
        }
        if (!viewer.hasPermission(Permission.MEDIA_ASSET_READ_CASE)) {
            return new Details(context, List.of(), true, List.copyOf(fields));
        }
        if (resolved.content() instanceof CommentCaseSnapshots.Snapshot comment) {
            // An internal GIF reference is not a generic media authorization. Verify the exact current
            // owner/target attachment even for staff; JsonIgnore prevents leaking its raw asset id in content.
            MediaView gif = media.renderReadyCommentGifs(List.of(new MediaAccess.CommentGifRef(
                    comment.commentId(), comment.authorId(), comment.gifMediaId()))).get(comment.commentId());
            if (gif == null) {
                return new Details(context, List.of(), false, List.copyOf(fields));
            }
            fields.add("media");
            return new Details(context, List.of(gif), false, List.copyOf(fields));
        }
        Map<UUID, MediaView> views = media.renderAll(mediaIds);
        List<MediaView> ordered = new ArrayList<>(mediaIds.size());
        for (UUID mediaId : mediaIds) {
            MediaView view = views.get(mediaId);
            if (view != null) {
                ordered.add(view);
            }
        }
        if (!ordered.isEmpty()) {
            fields.add("media");
        }
        return new Details(context, List.copyOf(ordered), false, List.copyOf(fields));
    }

    private ContentContext commentContext(CommentCaseSnapshots.Snapshot comment, List<String> fields) {
        PostCaseSnapshots.Snapshot post = comment.postId() == null ? null
                : posts.postSnapshot(comment.postId()).orElse(null);
        if (post != null) {
            fields.add("context.parentPost.body");
        }
        CommentCaseSnapshots.Snapshot parent = null;
        int depth = 0;
        boolean capped = false;
        UUID next = comment.parentCommentId();
        Set<UUID> seen = new HashSet<>();
        seen.add(comment.commentId());
        while (next != null) {
            if (depth >= MAX_THREAD_WALK || !seen.add(next)) {
                capped = true;
                break;
            }
            Optional<CommentCaseSnapshots.Snapshot> ancestor = comments.commentSnapshot(next);
            if (ancestor.isEmpty()) {
                // A parent that no longer resolves still counts: the comment is a reply, one level down.
                depth++;
                break;
            }
            if (parent == null) {
                parent = ancestor.get();
                fields.add("context.parentComment.body");
            }
            depth++;
            next = ancestor.get().parentCommentId();
        }
        return new ContentContext(post, parent, depth, capped, null);
    }

    /** The target's own media, in the order its author arranged it. */
    static List<UUID> mediaIdsOf(Object content) {
        return switch (content) {
            case PostCaseSnapshots.Snapshot post ->
                    post.mediaAssetIds() == null ? List.of() : List.copyOf(post.mediaAssetIds());
            case CommentCaseSnapshots.Snapshot comment ->
                    comment.gifMediaId() == null ? List.of() : List.of(comment.gifMediaId());
            case StoryCaseSnapshots.Snapshot story ->
                    story.mediaAssetId() == null ? List.of() : List.of(story.mediaAssetId());
            case ShortVideoFacts video -> video.companionPost() == null || video.companionPost().mediaAssetIds() == null
                    ? List.of() : List.copyOf(video.companionPost().mediaAssetIds());
            case MediaCaseSnapshots.Snapshot asset -> asset.deleted() ? List.of() : List.of(asset.assetId());
            case null, default -> List.of();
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
     * What {@link #describe} adds to a resolved target.
     *
     * @param media          rendered media with short-lived signed URLs; empty when there is none or it was withheld
     * @param mediaWithheld  the target has media and the caller lacks {@code media:asset:read:case}
     * @param fieldsAccessed the context and media fields included, appended to the audit row's list
     */
    public record Details(ContentContext context, List<MediaView> media, boolean mediaWithheld,
                          List<String> fieldsAccessed) {
        public static final Details NONE = new Details(ContentContext.NONE, List.of(), false, List.of());
    }

    /**
     * Surrounding context for a target, where it has any.
     *
     * @param parentPost        for a comment: the post it is on
     * @param parentComment     for a reply: the comment it replies to; null for a top-level comment
     * @param threadDepth       for a comment: 0 top-level, 1 a reply, 2 a reply to a reply, …; null otherwise
     * @param threadDepthCapped the walk stopped at {@link #MAX_THREAD_WALK} (or at a cycle), so the depth is a floor
     * @param originalPost      for a repost or quote: the original post
     */
    public record ContentContext(PostCaseSnapshots.Snapshot parentPost, CommentCaseSnapshots.Snapshot parentComment,
                                 Integer threadDepth, boolean threadDepthCapped,
                                 PostCaseSnapshots.Snapshot originalPost) {
        public static final ContentContext NONE = new ContentContext(null, null, null, false, null);

        @Override
        public String toString() {
            return "ContentContext[depth=%s]".formatted(threadDepth);
        }
    }

    /**
     * A short video: its own facts and the companion post that carries its caption, media and engagement.
     *
     * @param companionPost null when the post no longer resolves
     */
    public record ShortVideoFacts(UUID itemId, UUID postId, UUID authorId, String audience, int durationMs,
                                  long viewCount, Instant createdAt, PostCaseSnapshots.Snapshot companionPost) {
        @Override
        public String toString() {
            return "ShortVideoFacts[%s]".formatted(itemId);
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
