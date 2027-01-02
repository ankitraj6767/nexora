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
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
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
    private final com.nexora.posts.domain.PostInsightsService insights;

    public PostController(PostService posts, com.nexora.posts.domain.PostInsightsService insights) {
        this.posts = posts;
        this.insights = insights;
    }

    /**
     * One post's numbers, for its author — or, for a page post, anybody with a role on the page.
     *
     * <p>{@code 404 POST_NOT_FOUND} for everybody else, identical to a post that does not exist. Only figures with a
     * maintained source are returned; impressions, per-type reactions and saves are absent on purpose — see
     * {@link com.nexora.posts.domain.PostInsightsService}.
     */
    @GetMapping("/{postId}/insights")
    @RequiresPermission(Permission.POSTS_INSIGHTS_READ_OWN)
    public com.nexora.posts.domain.PostInsightsService.Insights insights(@PathVariable UUID postId) {
        return insights.insights(CurrentPrincipal.require(), postId);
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
                null,
                request.location() == null ? null : request.location().toInput(),
                request.feeling(),
                request.scheduledFor()));
    }

    // ------------------------------------------------------------------ scheduled posts

    /**
     * The caller's own scheduled posts, soonest first, as a cursor page.
     *
     * <p>{@code posts:post:read}, not the scheduling permission: an account that has since lost the creator role
     * must still be able to see — and delete — what is queued under its name.
     */
    @GetMapping("/scheduled")
    @RequiresPermission(Permission.POSTS_POST_READ)
    public com.nexora.platform.pagination.Page<PostView> scheduled(
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.scheduled(CurrentPrincipal.require(), cursor, limit);
    }

    /** Moves a scheduled post. The same bounds as scheduling it: at least five minutes ahead, at most 90 days. */
    @PatchMapping("/{postId}/schedule")
    @RequiresPermission(Permission.POSTS_SCHEDULE_WRITE_OWN)
    public PostView reschedule(@PathVariable UUID postId, @Valid @RequestBody RescheduleRequest request) {
        return posts.reschedule(CurrentPrincipal.require(), postId, request.scheduledFor());
    }

    /**
     * Publishes a scheduled post now. The post then behaves exactly as if it had been published at this moment:
     * fan-out, indexing and mention notifications happen now, and its {@code createdAt} is now.
     */
    @PostMapping("/{postId}/publish-now")
    @RequiresPermission(Permission.POSTS_SCHEDULE_WRITE_OWN)
    public PostView publishNow(@PathVariable UUID postId) {
        return posts.publishNow(CurrentPrincipal.require(), postId);
    }

    /** Updates only a still-scheduled caption matching the editor's snapshot. */
    @PatchMapping("/{postId}/scheduled-caption")
    @RequiresPermission(Permission.POSTS_POST_UPDATE_OWN)
    public PostView editScheduledCaption(@PathVariable UUID postId,
                                         @Valid @RequestBody ScheduledCaptionRequest request) {
        return posts.editScheduledCaption(CurrentPrincipal.require(), postId, request.body(),
                request.expectedBody(), request.expectedScheduledFor());
    }

    /** Cancels the caller's own scheduled post only. An account that lost the creator role may still cancel. */
    @DeleteMapping("/{postId}/schedule")
    @RequiresPermission(value = Permission.POSTS_POST_DELETE_OWN, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void cancelScheduled(@PathVariable UUID postId) {
        posts.cancelScheduled(CurrentPrincipal.require(), postId);
    }

    // ------------------------------------------------------------------ profile tabs

    /**
     * An author's posts with photos, videos or GIFs — the profile's media tab. Gated exactly like the author
     * timeline: the profile first, then every post.
     */
    @GetMapping("/by/{authorId}/media")
    @PermitAnonymous(reason = "The media tab of a public profile is readable without an account, like the "
            + "timeline it is a slice of. The profile gate runs first and every post is gated individually; "
            + "anonymous callers satisfy no relationship.",
            enrichedWhenAuthenticated = true)
    public com.nexora.platform.pagination.Page<PostView> authorMedia(
            @PathVariable UUID authorId,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.authorMedia(CurrentPrincipal.get(), authorId, cursor, limit);
    }

    /**
     * Posts that mention an account — the profile's tagged tab. The mentioned account's profile gate runs first,
     * posts by authors it has a block with are excluded, and every post is gated for this viewer.
     */
    @GetMapping("/tagged/{userId}")
    @PermitAnonymous(reason = "Part of a public profile, like the timeline. The mentioned account's profile "
            + "gate runs first, posts by authors it has blocked or been blocked by are dropped, and each post is "
            + "gated for the viewer, so an anonymous reader sees only public posts on a public profile.",
            enrichedWhenAuthenticated = true)
    public com.nexora.platform.pagination.Page<PostView> tagged(
            @PathVariable UUID userId,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.tagged(CurrentPrincipal.get(), userId, cursor, limit);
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

    /** Signed, visible-row continuation for a published page's timeline. */
    @GetMapping("/page/{pageId}/page")
    @PermitAnonymous(reason = "A page is a public presence. This is the same current page and per-post gate "
            + "as the legacy public timeline, with an authorized signed continuation.", enrichedWhenAuthenticated = true)
    public com.nexora.platform.pagination.Page<PostView> pageTimelinePage(
            @PathVariable UUID pageId,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.pageTimelinePage(CurrentPrincipal.get(), pageId, cursor, limit);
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

    /** Signed, visible-row continuation for the existing community content timeline. */
    @GetMapping("/community/{communityId}/page")
    @PermitAnonymous(reason = "A PUBLIC community's timeline opens from shared links without an account. "
            + "The same current container and per-post gates as the legacy timeline apply.",
            enrichedWhenAuthenticated = true)
    public com.nexora.platform.pagination.Page<PostView> communityTimelinePage(
            @PathVariable UUID communityId,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.communityTimelinePage(CurrentPrincipal.get(), communityId, cursor, limit);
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

    /** Signed continuation of the existing profile Posts tab. */
    @GetMapping("/by/{authorId}/page")
    @PermitAnonymous(reason = "The same existing public profile and per-post gates as the author timeline, "
            + "with signed continuation.", enrichedWhenAuthenticated = true)
    public com.nexora.platform.pagination.Page<PostView> authorTimelinePage(
            @PathVariable UUID authorId,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.authorTimelinePage(CurrentPrincipal.get(), authorId, cursor, limit);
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

    /** Signed continuation of the caller's own published content. */
    @GetMapping("/mine/page")
    @RequiresPermission(Permission.POSTS_POST_READ)
    public com.nexora.platform.pagination.Page<PostView> ownTimelinePage(
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.ownTimelinePage(CurrentPrincipal.require(), cursor, limit);
    }

    @PatchMapping("/{postId}")
    @RequiresPermission(Permission.POSTS_POST_UPDATE_OWN)
    public PostView edit(@PathVariable UUID postId,
                         @Valid @RequestBody EditPostRequest request) {
        return posts.edit(CurrentPrincipal.require(), postId, new PostService.EditPostCommand(
                request.body(),
                request.location() == null ? null : request.location().toInput(),
                Boolean.TRUE.equals(request.clearLocation()),
                request.feeling(),
                Boolean.TRUE.equals(request.clearFeeling())));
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

    /** Conditional own standalone published post audience change; no custom or container edit. */
    @PatchMapping("/{postId}/standalone-audience")
    @RequiresPermission(Permission.POSTS_POST_AUDIENCE_WRITE_OWN)
    public PostView changeStandaloneAudience(@PathVariable UUID postId,
                                              @Valid @RequestBody StandaloneAudienceRequest request) {
        return posts.changeStandaloneAudience(CurrentPrincipal.require(), postId,
                Audience.valueOf(request.expectedAudience().name()), Audience.valueOf(request.audience().name()));
    }

    @DeleteMapping("/{postId}")
    @RequiresPermission(value = Permission.POSTS_POST_DELETE_OWN, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID postId) {
        posts.delete(CurrentPrincipal.require(), postId);
    }

    /**
     * Archives one of the caller's posts: hidden from everybody else, not deleted. Idempotent (PUT). The author's own
     * update permission, because archiving is the author changing who sees their post — the same kind of act as an
     * audience change, and reversible. 404 for somebody else's post.
     */
    @PutMapping("/{postId}/archive")
    @RequiresPermission(Permission.POSTS_POST_UPDATE_OWN)
    public PostView archive(@PathVariable UUID postId) {
        return posts.archive(CurrentPrincipal.require(), postId);
    }

    /** Restores an archived post to its audience. Idempotent. */
    @DeleteMapping("/{postId}/archive")
    @RequiresPermission(Permission.POSTS_POST_UPDATE_OWN)
    public PostView unarchive(@PathVariable UUID postId) {
        return posts.unarchive(CurrentPrincipal.require(), postId);
    }

    /** The caller's own archived posts, most recently archived first, as a cursor page. */
    @GetMapping("/archived")
    @RequiresPermission(Permission.POSTS_POST_READ)
    public com.nexora.platform.pagination.Page<PostView> archived(
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return posts.archived(CurrentPrincipal.require(), cursor, limit);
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
            UUID authorPageId,
            /*
             * Where the post was written: a place name, coordinates, or both. Coordinates are rounded to three
             * decimal places (about 110 m) before they are stored, whatever precision is sent.
             */
            @Valid LocationRequest location,
            /* A key from GET /api/v1/meta/feelings. Anything else is refused with UNKNOWN_FEELING. */
            @Size(max = 40) String feeling,
            /*
             * Publish later instead of now. At least five minutes and at most 90 days ahead (configurable).
             * Requires posts:schedule:write:own (CREATOR, BUSINESS); refused for page posts, community posts and
             * polls. Until then the post is visible to its author only and nothing is fanned out or notified.
             */
            Instant scheduledFor
    ) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "CreatePostRequest[audience=%s, bodyLength=%d, media=%d, poll=%s, page=%s, location=%s, "
                    + "feeling=%s, scheduledFor=%s]"
                    .formatted(audience, body == null ? 0 : body.length(),
                            mediaAssetIds == null ? 0 : mediaAssetIds.size(), poll != null, authorPageId,
                            location != null, feeling, scheduledFor);
        }
    }

    /**
     * A location. {@code name} alone, coordinates alone, or both; coordinates always as a pair.
     *
     * @param lat -90..90, rounded to three decimals on the server
     * @param lon -180..180, rounded to three decimals on the server
     */
    public record LocationRequest(
            /*
             * 160 code points, checked by the service (location.name / TOO_LONG). The bound here is in UTF-16 units
             * and only a backstop against an absurd payload: at 160 it refused names the column holds — a name of
             * emoji is two units per character.
             */
            @Size(max = 320) String name,
            @jakarta.validation.constraints.DecimalMin("-90.0") @jakarta.validation.constraints.DecimalMax("90.0")
            Double lat,
            @jakarta.validation.constraints.DecimalMin("-180.0")
            @jakarta.validation.constraints.DecimalMax("180.0")
            Double lon
    ) {
        PostService.LocationInput toInput() {
            return new PostService.LocationInput(name, lat, lon);
        }
    }

    /** @param scheduledFor the new publication time */
    public record RescheduleRequest(@jakarta.validation.constraints.NotNull Instant scheduledFor) {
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

    /**
     * An edit. Every field is optional and a null field is left unchanged; at least one change is required.
     *
     * @param body          the replacement text. When present it must not be blank
     * @param location      a replacement location
     * @param clearLocation true removes the location
     * @param feeling       a replacement feeling key
     * @param clearFeeling  true removes the feeling
     */
    public record EditPostRequest(
            @Size(max = 5000) String body,
            @Valid LocationRequest location,
            Boolean clearLocation,
            @Size(max = 40) String feeling,
            Boolean clearFeeling
    ) {
        @Override
        public String toString() {
            return "EditPostRequest[bodyLength=%d, location=%s, clearLocation=%s, feeling=%s, clearFeeling=%s]"
                    .formatted(body == null ? 0 : body.length(), location != null, clearLocation, feeling,
                            clearFeeling);
        }
    }

    /** The exact prior caption and publish time prevent stale scheduled-editor writes. */
    public record ScheduledCaptionRequest(
            @jakarta.validation.constraints.NotBlank @Size(max = 5000) String body,
            @jakarta.validation.constraints.NotNull @Size(max = 5000) String expectedBody,
            @jakarta.validation.constraints.NotNull Instant expectedScheduledFor
    ) {
        @Override public String toString() { return "ScheduledCaptionRequest[body withheld]"; }
    }

    public enum StandaloneAudience {
        PUBLIC, FOLLOWERS, FRIENDS, CLOSE_FRIENDS, PRIVATE
    }

    public record StandaloneAudienceRequest(
            @jakarta.validation.constraints.NotNull StandaloneAudience expectedAudience,
            @jakarta.validation.constraints.NotNull StandaloneAudience audience
    ) {
    }

    public record ChangeAudienceRequest(
            @jakarta.validation.constraints.NotNull Audience audience,
            List<UUID> customAudienceUserIds
    ) {
    }
}
