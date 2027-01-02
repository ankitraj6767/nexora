package com.nexora.posts.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A post as one particular viewer is allowed to see it.
 *
 * @param body       plain text. Clients render it as text and apply {@code entities} as overlays; there is
 *                   no markup here and a client that inserts any is introducing an XSS bug of its own
 * @param entities   mention, hashtag and link spans as <b>code-point</b> offsets into {@code body}. A
 *                   client using UTF-16 offsets directly will mis-highlight any body containing emoji or
 *                   Devanagari, so the offsets are documented as code points at every layer
 * @param editedAt   non-null when the post has been edited. Clients must surface this: a silent edit is a
 *                   way to change what a widely-shared post said after the fact
 * @param canReply   whether this viewer may reply, computed from the author's reply settings rather than
 *                   guessed, so a disabled control is never shown where the action would fail
 * @param viewerReaction the viewer's own reaction key, or null
 * @param viewerBookmarked whether <em>this viewer</em> has saved the post. Always false for an anonymous
 *                   reader. There is deliberately no count beside it: a bookmark is private, and a
 *                   "42 people saved this" number would undo that by aggregation — which is the whole reason
 *                   saving is a separate action from reacting
 * @param media      attached media in the author's chosen order, carrying short-lived signed URLs. An asset
 *                   still processing appears here with a non-{@code READY} status and no renditions, because a
 *                   client showing "processing" is honest and one omitting the slot makes the post appear to
 *                   have lost an image
 */
public record PostView(
        UUID id,
        /*
         * The account that wrote it — or null when a page did.
         *
         * Nullable, and a client that assumes otherwise will break on a page post. That is deliberate: on a page
         * post this field, `authorHandle` and `authorDisplayName` are all null and `authorPage` carries the
         * identity instead. Which employee published for a brand is not public information, and a client cannot
         * accidentally reveal a value it was never sent.
         *
         * The account is still recorded on the row — moderation, rate limiting and audit act on a person, never on
         * a page — so this is a projection rule rather than missing data. `isOwn` is still computed against it, so
         * the operator keeps their own controls on their own post.
         */
        UUID authorId,
        String authorHandle,
        String authorDisplayName,
        /*
         * The page that published it, or null for a post by an account.
         *
         * Exactly one of `authorPage` and `authorId` is non-null. Clients branch on this field: when it is
         * present, render the page as the author and link to the page rather than to a profile.
         */
        AuthorPage authorPage,
        String kind,
        String body,
        String audience,
        String replySettings,
        boolean allowReshare,
        List<EntitySpan> entities,
        List<com.nexora.media.api.MediaView> media,
        String locationName,
        String feeling,
        String language,
        int reactionCount,
        int commentCount,
        int shareCount,
        String viewerReaction,
        boolean viewerBookmarked,
        boolean canReply,
        boolean isOwn,
        Instant editedAt,
        Instant createdAt,
        PollView poll,
        SharedPost originalPost,
        /*
         * The community this post was written into, or null for an ordinary post.
         *
         * An id and nothing else — no name, no slug. Deliberate: a client rendering a community post already
         * knows which community it is looking at, because it asked for that community's timeline. The one
         * surface that does not is the home feed, and resolving a name there would mean `posts` projecting a
         * `communities` field that goes stale the moment a community is renamed. A client that needs the name
         * fetches the community.
         *
         * Safe to expose despite the community possibly being private: by the time a PostView exists, the
         * container gate has already allowed this viewer, so they are permitted to know the community exists.
         */
        UUID communityId,
        /*
         * Whether this post is waiting on a community moderator.
         *
         * Only ever true for its own author or for a moderator of that community — everybody else is refused the
         * post entirely by the container stage. So this is not a leak, and it is necessary: an author who cannot
         * see that their post is held has no way to distinguish "under review" from "lost", which is the
         * complaint every approval queue generates when it is invisible.
         */
        boolean pendingApproval,
        /*
         * Where the author says the post was written, or null. `locationName` above predates this and carries the
         * same name; it stays for clients that already read it.
         *
         * Coordinates are rounded to three decimal places (about 110 m) before they are stored, so this never
         * carries anything more precise than a neighbourhood — see PostEntity#setLocation.
         */
        Location location,
        /*
         * PUBLISHED, SCHEDULED or PENDING_APPROVAL. Anything but PUBLISHED is only ever seen by the post's own
         * author (or, for PENDING_APPROVAL, the community's moderators) — every other reader is refused the post
         * entirely — so this discloses nothing to anybody who could not already see it.
         */
        String state,
        /* When a SCHEDULED post will publish; null for every other state. */
        Instant scheduledFor,
        /*
         * A card for the post's first http(s) link, or null (absent) when there is no link, the page has not been
         * fetched yet, or it could not or may not be — see LinkPreview. Additive; filled in asynchronously after
         * publication, so a post read straight after creating it has none yet.
         */
        LinkPreview linkPreview,
        /*
         * When the author archived the post (V1060); null when it is not archived, and always null for anybody but
         * the author — nobody else can read an archived post. Additive.
         */
        Instant archivedAt,
        /*
         * True when this post is PENDING_APPROVAL and none of its community's moderators can review it because the
         * author has blocked every active moderator and the owner (PRIVACY_MODEL.md §4.1: a moderator in a block
         * with the author can neither see nor decide the post). It then stays pending — there is no platform-queue
         * fallback — so the author is told, and can unblock or delete it, rather than wait for ever.
         *
         * Only the author's OWN blocks set it. When a moderator blocked the author the post is just as stuck, but
         * saying so would tell the author they were blocked, which §4.1 forbids, so it reads as ordinary pending
         * (CommunityModerationRouter). Only ever true for the post's own author; recomputed on every read, so it
         * clears when a block is lifted or a moderator is added. Additive; false everywhere else.
         */
        boolean pendingReviewUnavailable,
        /*
         * Set when the post's community moderators removed it from the community (V1078): the post is then readable by
         * its author alone (it is also archived — see archivedAt — and cannot be unarchived), and a client shows
         * "Removed by community moderators" with the reason. Only ever non-null for the post's own author; which
         * moderator removed it is never included. Additive; null everywhere else.
         */
        CommunityRemoval communityRemoval,
        /** Affordance for the narrower standalone own-audience route; false is not an explanation of why. */
        @io.swagger.v3.oas.annotations.media.Schema(
                requiredMode = io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED)
        boolean viewerCanChangeStandaloneAudience
) {

    /**
     * Why and when a community's moderators removed the viewer's own post (V1078).
     *
     * @param reason    {@link CommunityRemovalReason} name
     * @param removedAt when it was removed
     */
    public record CommunityRemoval(String reason, Instant removedAt) {
    }


    /**
     * What the linked page says about itself, as fetched once by the server.
     *
     * <p>Every text field is <b>plain text</b> from a third party, already entity-decoded and stripped of control
     * and bidi characters. Render it as text, exactly like {@code body}; a client that interprets it as markup has
     * given the linked site a way to inject into our UI.
     *
     * @param url         the link as the author posted it (normalised). Never the page's self-declared canonical or
     *                    {@code og:url}, so a card cannot claim to be somewhere other than where it goes
     * @param title       {@code og:title}, falling back to the page's {@code <title>}; may be null
     * @param description {@code og:description} or the meta description; may be null
     * @param imageUrl    {@code og:image}, https only, on the site's own host. Load it from there — the server does
     *                    not proxy or re-host it, and it may be gone by the time it is loaded
     * @param siteName    {@code og:site_name}; may be null, in which case show the url's host
     */
    public record LinkPreview(String url, String title, String description, String imageUrl, String siteName) {
    }

    /**
     * A post's location.
     *
     * @param name the place as the author named it, or null for coordinates alone
     * @param lat  rounded to three decimals, or null when the author named a place without coordinates
     * @param lon  as {@code lat}
     */
    public record Location(String name, Double lat, Double lon) {
    }

    /**
     * The page that published a post, as its readers see it.
     *
     * <p>Enough to render the byline and link to the page, and nothing more. No owner, no roles, no follower
     * count: a byline is not a page profile, and the operator behind a page post is deliberately absent from this
     * record as well as from its parent — see {@link PostView#authorId}.
     *
     * @param slug     the form that appears in a link, so a client can route to the page without a second fetch
     * @param verified whether the page carries a badge. Rendered beside the name, so it has to travel with it —
     *                 a client that fetched it separately would show an unverified byline until the second
     *                 request landed, which on a feed is every byline
     */
    public record AuthorPage(
            UUID pageId,
            String slug,
            String name,
            boolean verified,
            UUID avatarMediaId
    ) {
    }

    /**
     * The post a {@code REPOST} or {@code QUOTE} points at.
     *
     * <h2>Why this is not a nested {@code PostView}</h2>
     * Because a {@code PostView} contains this field, and a quote of a quote of a quote would then serialise
     * to an arbitrarily deep tree. Bounding the depth with a counter would work and would put the bound in
     * whichever code remembered to pass it; making the embedded type structurally unable to nest puts the
     * bound in the type. One level is also all any client renders.
     *
     * <p>The consequence, stated so nobody is surprised: quoting a quote shows the immediate parent and not
     * the root. That matches what every other platform does and is what a reader expects — the parent is what
     * the quoter was responding to.
     *
     * <h2>{@code unavailable} is the privacy-critical field</h2>
     * A quote can point at a post the viewer may not see: a friends-only original, a deleted one, or one whose
     * author has since blocked the viewer. In every one of those cases this record carries
     * {@code unavailable = true} and <b>every other field null</b>, and the quoter's own words are still
     * shown. Returning the original's body here would turn quoting into a way to relay private posts to
     * anybody — the exact hole that makes embedded content dangerous.
     *
     * @param unavailable true when the original is deleted or invisible to this viewer. Everything else is
     *                    then null, including {@code authorHandle} — the author's identity is itself a
     *                    disclosure when the post is from a blocked account
     */
    public record SharedPost(
            UUID id,
            boolean unavailable,
            UUID authorId,
            String authorHandle,
            String authorDisplayName,
            String kind,
            String body,
            List<com.nexora.media.api.MediaView> media,
            Instant createdAt
    ) {

        /** The original is gone or off-limits. Carries the id only, so a client can key on it. */
        public static SharedPost unavailable(UUID id) {
            return new SharedPost(id, true, null, null, null, null, null, List.of(), null);
        }

        public static SharedPost of(UUID id, UUID authorId, String authorHandle,
                                    String authorDisplayName, String kind, String body,
                                    List<com.nexora.media.api.MediaView> media, Instant createdAt) {
            return new SharedPost(id, false, authorId, authorHandle, authorDisplayName, kind, body,
                    media, createdAt);
        }
    }

    /**
     * One span inside the body.
     *
     * @param kind        {@code MENTION} | {@code HASHTAG} | {@code LINK} | {@code CASHTAG}
     * @param start       inclusive code-point offset
     * @param end         exclusive code-point offset
     * @param targetUserId for a resolved mention; null when unresolved
     * @param resolved    false for a mention that did not resolve or was declined by the target's privacy
     *                    settings. Clients must render an unresolved mention as plain text, not as a link
     */
    public record EntitySpan(
            String kind,
            int start,
            int end,
            UUID targetUserId,
            String hashtag,
            String url,
            boolean resolved
    ) {
    }
}
