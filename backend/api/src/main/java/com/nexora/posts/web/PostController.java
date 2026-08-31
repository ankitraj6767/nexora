package com.nexora.posts.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.posts.api.PostView;
import com.nexora.posts.domain.PollService;
import com.nexora.posts.domain.PostEntity;
import com.nexora.posts.domain.PostService;
import com.nexora.privacy.api.Audience;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Posts.
 *
 * <h2>Pagination is keyset, never offset</h2>
 * The {@code before} parameter is the previous page's last {@code createdAt}. Offset pagination is absent
 * from this API entirely: it makes the database walk and discard rows to reach page 500, and it silently
 * skips or duplicates items when something is inserted mid-scroll — which on a feed is constant.
 *
 * <p>A page may come back shorter than {@code limit} because posts the viewer may not see are dropped
 * rather than replaced with placeholders. A placeholder would confirm that hidden content exists, which for
 * a friends-only post is exactly the disclosure the audience prevents. Clients must therefore treat the
 * returned items' last timestamp as the cursor and not infer "no more" from a short page.
 */
@RestController
@RequestMapping("/api/v1/posts")
public class PostController {

    private final PostService posts;

    public PostController(PostService posts) {
        this.posts = posts;
    }

    @PostMapping
    @RequiresPermission(Permission.POSTS_POST_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public PostView create(@Valid @RequestBody CreatePostRequest request) {
        return posts.create(CurrentPrincipal.require(), new PostService.CreatePostCommand(
                request.body(),
                request.audience(),
                request.replySettings(),
                request.allowReshare() == null || request.allowReshare(),
                request.language(),
                request.customAudienceUserIds(),
                request.mediaAssetIds(),
                request.poll() == null ? null : request.poll().toCommand(),
                request.communityId(),
                request.authorPageId(),
                // The composer never chooses a kind: it is derived from what was actually attached. The
                // override exists solely for PostComposition's companion posts and is deliberately not
                // reachable from a request body — a client that could name the kind could publish a
                // SHORT_VIDEO post with no video in it.
                null));
    }

    // ------------------------------------------------------------------ page posts

    /**
     * A page's posts, newest first.
     *
     * <p>Anonymous-permitted for the same reason a community's timeline is: a page is a public presence and a
     * shared link has to open. Every page post is {@code PUBLIC} by construction, so there is nothing here an
     * account would be shown that an anonymous reader would not — but the gate still runs, and an unpublished or
     * deleted page answers {@code 404} to both.
     *
     * <p>On {@code posts} rather than on {@code PageController} because it returns {@code PostView}s and the gate
     * that produces them lives here. {@code pages} does not import {@code posts}, and keeping it that way is what
     * stops the dependency between the two becoming a cycle.
     */
    @GetMapping("/page/{pageId}")
    @PermitAnonymous(reason = "A page is a public presence and its posts open from a shared link without an "
            + "account, the same way a public post does. Every page post is PUBLIC by construction "
            + "(posts_post_page_is_public), so anonymous and authenticated readers see the same list; an "
            + "unpublished, draft or deleted page answers 404 to both.",
            enrichedWhenAuthenticated = true)
    public List<PostView> pageTimeline(
            @PathVariable UUID pageId,
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.pageTimeline(CurrentPrincipal.get(), pageId, before, limit);
    }

    // ------------------------------------------------------------------ community posts

    /**
     * A community's posts, newest first.
     *
     * <p>Anonymous-permitted, because a {@code PUBLIC} community's posts are readable without an account for the
     * same reason a public post is: a shared link has to open. The gate runs identically for an anonymous and an
     * authenticated caller — a {@code PRIVATE} community answers {@code 404} to both unless the caller is a
     * member, and a {@code RESTRICTED} one refuses its contents.
     *
     * <p>On {@code posts} rather than on {@code CommunityController} because it returns {@code PostView}s and the
     * gate that produces them lives here. {@code communities} does not import {@code posts}, and keeping it that
     * way is what stops the dependency between the two becoming a cycle.
     */
    @GetMapping("/community/{communityId}")
    @PermitAnonymous(reason = "A PUBLIC community's posts open from a shared link without an account, the same "
            + "way a public post does. The container gate runs identically for anonymous and authenticated "
            + "callers: a PRIVATE community returns 404 and a RESTRICTED one refuses its contents, so anonymous "
            + "means unauthenticated rather than unguarded.",
            enrichedWhenAuthenticated = true)
    public List<PostView> communityTimeline(
            @PathVariable UUID communityId,
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.communityTimeline(CurrentPrincipal.get(), communityId, before, limit);
    }

    /**
     * Posts awaiting approval in one community, oldest first. Moderators and owners only.
     *
     * <p>Not anonymous, obviously — but note it is also not merely member-gated: a plain member gets {@code 403}.
     * A held post has not been published, so nobody but its author and the community's moderators has any basis
     * to know it was written.
     */
    @GetMapping("/community/{communityId}/pending")
    @RequiresPermission(Permission.POSTS_POST_READ)
    public List<PostView> communityApprovalQueue(
            @PathVariable UUID communityId,
            @RequestParam(name = "limit", defaultValue = "25") int limit) {
        return posts.communityApprovalQueue(CurrentPrincipal.require(), communityId, limit);
    }

    /** Publishes a held post. Moderators and owners only. Idempotent. */
    @PostMapping("/community/{communityId}/pending/{postId}/approve")
    @RequiresPermission(Permission.POSTS_POST_READ)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void approveCommunityPost(@PathVariable UUID communityId, @PathVariable UUID postId) {
        posts.approveCommunityPost(CurrentPrincipal.require(), communityId, postId);
    }

    /**
     * Rejects a held post. Moderators and owners only.
     *
     * <p>The author is not notified, matching a denied join request: a rejection notice is a prompt to repost.
     * The post leaves their pending list, which is how they find out.
     */
    @PostMapping("/community/{communityId}/pending/{postId}/reject")
    @RequiresPermission(Permission.POSTS_POST_READ)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void rejectCommunityPost(@PathVariable UUID communityId, @PathVariable UUID postId) {
        posts.rejectCommunityPost(CurrentPrincipal.require(), communityId, postId);
    }

    /**
     * The caller's own posts awaiting approval, across every community.
     *
     * <p>Exists so a community with approval switched on does not look like it discards posts silently.
     */
    @GetMapping("/mine/pending")
    @RequiresPermission(Permission.POSTS_POST_READ)
    public List<PostView> myPendingPosts(
            @RequestParam(name = "limit", defaultValue = "25") int limit) {
        return posts.myPendingPosts(CurrentPrincipal.require(), limit);
    }

    /**
     * Reposts a post, or quotes it when a body is supplied.
     *
     * <p>One route rather than two, because the two differ only in whether there are words. Separate
     * {@code /repost} and {@code /quote} endpoints would share every check — visibility, {@code allowReshare},
     * rate limit, audience resolution — and differ in one branch, which is a copy waiting to drift.
     *
     * <p>Idempotent for a plain repost: a second call returns the existing one. Not idempotent for a quote,
     * correctly — two quotes of the same post carry different words and are two different posts.
     */
    @PostMapping("/{postId}/share")
    @RequiresPermission(Permission.POSTS_SHARE_WRITE)
    @ResponseStatus(HttpStatus.CREATED)
    public PostView share(@PathVariable UUID postId,
                          @Valid @RequestBody(required = false) ShareRequest request) {
        ShareRequest body = request == null ? new ShareRequest(null, null) : request;
        return posts.share(CurrentPrincipal.require(), postId, body.body(), body.audience());
    }

    /**
     * Removes the caller's plain repost of a post.
     *
     * <p>Idempotent, and deliberately only for reposts — a quote is deleted through
     * {@code DELETE /posts/{id}} like the post it is.
     */
    @DeleteMapping("/{postId}/share")
    @RequiresPermission(Permission.POSTS_SHARE_WRITE)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unshare(@PathVariable UUID postId) {
        posts.unshare(CurrentPrincipal.require(), postId);
    }

    /**
     * Reads one post.
     *
     * <p>Anonymous readers see {@code PUBLIC} posts; the same evaluator decides for both, with anonymous
     * simply satisfying no relationship. A post the viewer may not see returns {@code 404 POST_NOT_FOUND},
     * identical to one that never existed.
     */
    @GetMapping("/{postId}")
    @PermitAnonymous(reason = "A shared link to a public post must open without an account. The privacy "
            + "gate runs identically for anonymous and authenticated viewers; a non-public post returns "
            + "404, indistinguishable from an absent one.",
            enrichedWhenAuthenticated = true)
    public PostView read(@PathVariable UUID postId) {
        return posts.read(CurrentPrincipal.get(), postId);
    }

    /** An author's timeline, as this viewer may see it. */
    @GetMapping("/by/{authorId}")
    @PermitAnonymous(reason = "The public part of a public profile's timeline is readable without an "
            + "account. Gated per post, and preceded by the profile gate so an invisible account has no "
            + "visible timeline.",
            enrichedWhenAuthenticated = true)
    public List<PostView> authorTimeline(
            @PathVariable UUID authorId,
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.authorTimeline(CurrentPrincipal.get(), authorId, before, limit);
    }

    /**
     * Recent public posts.
     *
     * <p>Not a ranked feed. This is the honest signed-out surface: newest public posts, no personalisation,
     * no ranking. The ranked feed belongs to the {@code feed} module and does not exist yet, so this
     * endpoint does not pretend to be it.
     */
    @GetMapping("/public")
    @PermitAnonymous(reason = "Chronological public posts, the signed-out discover surface. Only "
            + "audience=PUBLIC rows are selected, enforced in the query as well as by the gate.")
    public List<PostView> publicRecent(
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.publicRecent(CurrentPrincipal.get(), before, limit);
    }

    /** The caller's own posts, including ones only they can see. */
    @GetMapping("/mine")
    @RequiresPermission(Permission.POSTS_POST_READ)
    public List<PostView> mine(
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        NexoraPrincipal actor = CurrentPrincipal.require();
        return posts.authorTimeline(actor, actor.userId(), before, limit);
    }

    @PatchMapping("/{postId}")
    @RequiresPermission(Permission.POSTS_POST_UPDATE_OWN)
    public PostView edit(@PathVariable UUID postId,
                         @Valid @RequestBody EditPostRequest request) {
        return posts.edit(CurrentPrincipal.require(), postId, request.body());
    }

    /**
     * Changes a published post's audience.
     *
     * <p>Separate from the body edit so that narrowing an audience does not mark the post as edited. A
     * privacy change is not a content change, and conflating them would make every tightening look to
     * readers like the text had been altered.
     */
    @PatchMapping("/{postId}/audience")
    @RequiresPermission(Permission.POSTS_POST_AUDIENCE_WRITE_OWN)
    public PostView changeAudience(@PathVariable UUID postId,
                                   @Valid @RequestBody ChangeAudienceRequest request) {
        return posts.changeAudience(CurrentPrincipal.require(), postId,
                request.audience(), request.customAudienceUserIds());
    }

    @DeleteMapping("/{postId}")
    @RequiresPermission(value = Permission.POSTS_POST_DELETE_OWN, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID postId) {
        posts.delete(CurrentPrincipal.require(), postId);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param body     plain text. Mentions, hashtags and links are extracted server-side into offset spans;
     *                 clients must not send markup and must not expect any back. Optional when
     *                 {@code mediaAssetIds} is non-empty — a photo does not have to carry a caption, and
     *                 {@code @NotBlank} here would force one onto every image post
     * @param audience null uses the author's default post audience. The account's standing ceiling narrows
     *                 whatever is chosen
     * @param customAudienceUserIds only read when the effective audience is {@code CUSTOM}. An empty list
     *                 means nobody, and is not widened
     * @param mediaAssetIds ids from {@code POST /media/tickets}, in display order. Assets need not have
     *                 finished processing: the post publishes immediately and each slot reports its own status,
     *                 because making the author wait for a transcode to see their own post is the wrong
     *                 trade
     */
    public record CreatePostRequest(
            @Size(max = 5000) String body,
            Audience audience,
            PostEntity.ReplySettings replySettings,
            Boolean allowReshare,
            @Size(max = 10) String language,
            List<UUID> customAudienceUserIds,
            @Size(max = 10) List<UUID> mediaAssetIds,
            @Valid PollRequest poll,
            /*
             * Post into a community rather than to the author's own followers.
             *
             * Null for an ordinary post, which is the overwhelmingly common case. When set, the author must be an
             * active, unbanned member — checked server-side, so a client cannot post into a community by guessing
             * an id.
             *
             * The audience still applies and is still the author's choice: community membership is an additional
             * gate rather than a replacement, so a FRIENDS post in a community reaches people who are both. That
             * is why there is no `COMMUNITY` audience value to send here instead.
             */
            UUID communityId,
            /*
             * Publish as this page rather than as the account. Null for an ordinary post.
             *
             * The caller must hold EDITOR or better on the page and the page must be published — checked
             * server-side against `pages`, so a client cannot post as a page by guessing an id. A draft page
             * answers 404 rather than 403, because whether a draft page exists is not public.
             *
             * Mutually exclusive with `communityId`, and the audience must be PUBLIC or omitted. Both are refused
             * with a field-shaped error rather than reconciled: a page has followers rather than friends, so every
             * narrower audience would be resolved against the operator's own graph and would mean something the
             * reader would not expect.
             */
            UUID authorPageId
    ) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "CreatePostRequest[audience=%s, bodyLength=%d, media=%d, poll=%s, page=%s]"
                    .formatted(audience, body == null ? 0 : body.length(),
                            mediaAssetIds == null ? 0 : mediaAssetIds.size(), poll != null, authorPageId);
        }
    }

    /**
     * A poll attached to a new post.
     *
     * @param durationSeconds how long voting stays open; null means one day. Seconds rather than an ISO
     *                        duration string because every client already has an integer picker for it, and
     *                        {@code Duration} deserialisation from JSON is a source of surprises
     */
    public record PollRequest(
            @Size(max = 300) String question,
            @jakarta.validation.constraints.NotEmpty @Size(max = 12) List<@Size(max = 120) String> options,
            Boolean multipleChoice,
            @jakarta.validation.constraints.Min(300) @jakarta.validation.constraints.Max(604_800)
            Long durationSeconds
    ) {
        PollService.CreatePollCommand toCommand() {
            return new PollService.CreatePollCommand(
                    question,
                    options,
                    Boolean.TRUE.equals(multipleChoice),
                    durationSeconds == null ? null : java.time.Duration.ofSeconds(durationSeconds));
        }
    }

    /**
     * A repost or a quote.
     *
     * @param body     null or blank makes it a plain repost; anything else makes it a quote
     * @param audience the share's own audience; null uses the caller's default. It cannot widen access to the
     *                 original, which is re-gated per viewer
     */
    public record ShareRequest(@Size(max = 5000) String body, Audience audience) {
        @Override
        public String toString() {
            return "ShareRequest[audience=%s, bodyLength=%d]"
                    .formatted(audience, body == null ? 0 : body.length());
        }
    }

    public record EditPostRequest(@NotBlank @Size(max = 5000) String body) {
        @Override
        public String toString() {
            return "EditPostRequest[bodyLength=%d]".formatted(body == null ? 0 : body.length());
        }
    }

    public record ChangeAudienceRequest(
            @jakarta.validation.constraints.NotNull Audience audience,
            List<UUID> customAudienceUserIds
    ) {
    }
}
