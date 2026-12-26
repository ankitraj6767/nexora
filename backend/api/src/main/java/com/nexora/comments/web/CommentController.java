package com.nexora.comments.web;

import com.nexora.comments.api.CommentView;
import com.nexora.comments.domain.CommentControlEntity;
import com.nexora.comments.domain.CommentService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.privacy.api.PrivacyLevel;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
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
 * Comments and their controls.
 *
 * <h2>A held comment returns {@code 201}, not an error</h2>
 * When the post author's controls hold a comment for review, the request succeeded: the comment exists, its
 * author can see it, and the response says {@code pendingReview: true}. Returning an error would be a lie —
 * the comment was accepted — and silently returning success while hiding it from its author would be shadow
 * banning. The client's job is to render the label.
 */
@RestController
@RequestMapping("/api/v1")
public class CommentController {

    private final CommentService comments;

    public CommentController(CommentService comments) {
        this.comments = comments;
    }

    // ------------------------------------------------------------------ read

    /**
     * A post's comments with their replies.
     *
     * <h2>Order</h2>
     * {@code sort} orders the top-level comments: {@code OLDEST} (the default, and the only order this endpoint
     * had before the parameter existed), {@code NEWEST}, {@code MOST_LIKED} or {@code RELEVANT}. Every order puts
     * the pinned comment first on the first page. Replies always stay grouped under their root, oldest first.
     *
     * <h2>Paging</h2>
     * The body stays a bare JSON array, because clients already in the field parse it as one. The next page's
     * opaque cursor is therefore returned in the {@code X-Next-Cursor} response header and sent back as
     * {@code ?cursor=}. An absent header is the end of the thread — a page can be shorter than {@code limit}
     * without being the last, because withheld comments are dropped rather than replaced with placeholders.
     *
     * <p>{@code after} (a timestamp) is the legacy pager and still works exactly as it did, for the oldest-first
     * order only. It cannot be combined with {@code sort} or {@code cursor}; a request that sends it gets the
     * legacy behaviour and no cursor header.
     *
     * <p>Two queries for the whole page — the roots, then every reply for those roots at once — plus one for
     * blocks and one for moderation labels. Comments by an account the viewer has blocked, or that has blocked
     * the viewer, are withheld along with their replies.
     */
    @GetMapping("/posts/{postId}/comments")
    @PermitAnonymous(reason = "Comments on a post the viewer can already see are part of that post. The "
            + "post's own gate runs first, so an invisible post yields 404 rather than an empty list.",
            enrichedWhenAuthenticated = true)
    public List<CommentView> thread(@PathVariable UUID postId,
                                    @RequestParam(name = "after", required = false) Instant after,
                                    @RequestParam(name = "sort", required = false)
                                    com.nexora.comments.api.CommentSort sort,
                                    @RequestParam(name = "cursor", required = false) String cursor,
                                    @RequestParam(name = "limit", defaultValue = "20") int limit,
                                    @RequestParam(name = "showMuted", defaultValue = "false") boolean showMuted,
                                    jakarta.servlet.http.HttpServletResponse response) {
        if (after != null) {
            if (sort != null || cursor != null) {
                throw com.nexora.platform.error.NexoraException.validation("after", "CONFLICTING_PAGER",
                        "Page with either after or sort/cursor, not both.");
            }
            return comments.thread(CurrentPrincipal.get(), postId, after, limit, showMuted);
        }
        CommentService.ThreadPage page = comments.thread(CurrentPrincipal.get(), postId, sort, cursor, limit,
                showMuted);
        if (page.nextCursor() != null) {
            response.setHeader(NEXT_CURSOR_HEADER, page.nextCursor());
        }
        return page.items();
    }

    /** Carries the next page's cursor for list responses whose body must remain a bare array. */
    static final String NEXT_CURSOR_HEADER = "X-Next-Cursor";

    /** The post author's approval queue. Only the post author. */
    @GetMapping("/posts/{postId}/comments/held")
    @RequiresPermission(Permission.COMMENTS_APPROVAL_MANAGE_OWN)
    public List<CommentView> held(@PathVariable UUID postId) {
        return comments.heldForReview(CurrentPrincipal.require(), postId);
    }

    // ------------------------------------------------------------------ write

    @PostMapping("/posts/{postId}/comments")
    @RequiresPermission(Permission.COMMENTS_COMMENT_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public CommentView create(@PathVariable UUID postId,
                              @Valid @RequestBody CreateCommentRequest request) {
        return comments.create(CurrentPrincipal.require(), postId,
                request.parentCommentId(), request.body(), request.gifMediaId());
    }

    /**
     * Deletes a comment.
     *
     * <p>Permitted for the comment's author and for the post author — their words and their space
     * respectively. Anyone else gets {@code 404}, not {@code 403}, because confirming the comment exists but
     * belongs to someone else is itself a disclosure.
     */
    /**
     * Edits the caller's own comment, within the edit window.
     *
     * <p>{@code COMMENTS_COMMENT_UPDATE_OWN} has been catalogued and granted to {@code USER} since the module was
     * built and was reachable by no route, so a typo in a comment was permanent. What people did instead was
     * delete and repost, which discards every reply underneath.
     *
     * <p>{@code PATCH}, not {@code PUT}: the body is the only editable field and the response is the comment as it
     * now stands. The window is published as {@code commentEditWindowSeconds} by {@code GET /meta/config} so the
     * control can be hidden rather than offered and refused.
     */
    @PatchMapping("/comments/{commentId}")
    @RequiresPermission(Permission.COMMENTS_COMMENT_UPDATE_OWN)
    public CommentView edit(@PathVariable UUID commentId,
                            @Valid @RequestBody EditCommentRequest request) {
        return comments.edit(CurrentPrincipal.require(), commentId, request.body());
    }

    /**
     * Pins or unpins a comment on the caller's own post.
     *
     * <p>{@code comments_comment.pinned_at} has ordered every thread read since the module was built and nothing
     * set it, so the ordering clause was live against a permanently-null column. {@code COMMENTS_COMMENT_PIN_ON_OWN_CONTENT}
     * was likewise catalogued, granted, and reachable by nothing.
     *
     * <p>One route for both directions with the state in the body, rather than a {@code POST /pin} and a
     * {@code DELETE /pin}. Pinning is a toggle on one field and the client already knows which state it wants; two
     * routes would mean a client that has lost track of the current state can pick the wrong one and get a
     * confusing refusal, where this is idempotent per direction.
     */
    @PutMapping("/comments/{commentId}/pin")
    @RequiresPermission(Permission.COMMENTS_COMMENT_PIN_ON_OWN_CONTENT)
    public CommentView pin(@PathVariable UUID commentId,
                           @Valid @RequestBody PinCommentRequest request) {
        return comments.pin(CurrentPrincipal.require(), commentId, request.pinned());
    }

    @DeleteMapping("/comments/{commentId}")
    @RequiresPermission(Permission.COMMENTS_COMMENT_DELETE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID commentId) {
        comments.delete(CurrentPrincipal.require(), commentId);
    }

    @PostMapping("/comments/{commentId}/approve")
    @RequiresPermission(Permission.COMMENTS_APPROVAL_MANAGE_OWN)
    public CommentView approve(@PathVariable UUID commentId) {
        return comments.approve(CurrentPrincipal.require(), commentId);
    }

    /**
     * Hides a comment on the caller's own post.
     *
     * <p>The commenter is not notified and continues to see their own comment. That silence is the feature: a
     * person who knows they were hidden escalates, and this control exists to end an interaction rather than
     * to start one.
     */
    @PostMapping("/comments/{commentId}/hide")
    @RequiresPermission(Permission.COMMENTS_COMMENT_HIDE_ON_OWN_CONTENT)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void hide(@PathVariable UUID commentId) {
        comments.hide(CurrentPrincipal.require(), commentId);
    }

    // ------------------------------------------------------------------ controls

    /**
     * The caller's own comment controls.
     *
     * <p>Per account rather than per post: someone being harassed needs one switch that covers everything they
     * have written, not a setting to change on each of two hundred posts.
     */
    @GetMapping("/comments/controls")
    @RequiresPermission(Permission.COMMENTS_CONTROLS_WRITE_OWN)
    public CommentControlsResponse controls() {
        return CommentControlsResponse.of(comments.ownControls(CurrentPrincipal.require()));
    }

    @PatchMapping("/comments/controls")
    @RequiresPermission(Permission.COMMENTS_CONTROLS_WRITE_OWN)
    public CommentControlsResponse updateControls(
            @Valid @RequestBody UpdateControlsRequest request) {
        return CommentControlsResponse.of(comments.updateControls(
                CurrentPrincipal.require(),
                request.whoCanComment(),
                request.holdForReviewFrom(),
                request.blockedKeywords()));
    }

    // ------------------------------------------------------------------ payloads

    /** @param parentCommentId null for a top-level comment */
    public record CreateCommentRequest(
            UUID parentCommentId,
            @Size(max = 2000) String body,
            UUID gifMediaId
    ) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "CreateCommentRequest[parent=%s, bodyLength=%d]"
                    .formatted(parentCommentId, body == null ? 0 : body.length());
        }
    }

    /** The replacement body. Same bounds as creating one, so an edit cannot exceed what a create may write. */
    public record EditCommentRequest(
            @NotBlank @Size(max = 2000) String body
    ) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "EditCommentRequest[bodyLength=%d]".formatted(body == null ? 0 : body.length());
        }
    }

    /**
     * @param pinned the state being asked for, so the route is idempotent per direction. A boxed
     *               {@code Boolean} with {@code @NotNull} rather than a primitive: a primitive would silently
     *               default a missing field to {@code false}, turning a malformed pin request into an unpin
     */
    public record PinCommentRequest(
            @NotNull Boolean pinned
    ) {
    }

    /**
     * @param holdForReviewFrom names who is <b>trusted</b> to comment without review, not who is held.
     *                          {@code NO_ONE} therefore means nobody is held — which is why the interface
     *                          phrases this as "hold comments from people outside…" and never shows the value
     * @param blockedKeywords   plain case-insensitive substrings, never regular expressions. A user-supplied
     *                          regex would be a denial-of-service primitive the user controls
     */
    public record UpdateControlsRequest(
            PrivacyLevel whoCanComment,
            PrivacyLevel holdForReviewFrom,
            String[] blockedKeywords
    ) {
    }

    public record CommentControlsResponse(
            String whoCanComment,
            String holdForReviewFrom,
            List<String> blockedKeywords
    ) {
        static CommentControlsResponse of(CommentControlEntity control) {
            return new CommentControlsResponse(
                    control.getWhoCanComment().name(),
                    control.getHoldForReviewFrom().name(),
                    List.of(control.getBlockedKeywords()));
        }
    }
}
