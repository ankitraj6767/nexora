package com.nexora.posts.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.posts.api.PostView;
import com.nexora.posts.domain.EventDiscussionService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * An event's discussion thread (brief §24).
 *
 * <p>Served by {@code posts} under the event's path because every entry is a post — it returns {@code PostView}s,
 * and {@code events} must not import {@code posts}. Comments, reactions and reports on an entry go through the
 * ordinary post routes ({@code /posts/{postId}/comments}, {@code /reactions/POST/{postId}}, report intake), which
 * all apply the event's gate through {@code PostVisibility}.
 *
 * <h2>Who may do what</h2>
 * <ul>
 *   <li><b>Read</b> — anybody who can see the event, including a signed-out reader of a {@code PUBLIC} event.
 *       Everybody else gets {@code 404 EVENT_NOT_FOUND}, identical to the event itself.</li>
 *   <li><b>Post</b> — the host, co-hosts, invited guests, and anybody who answered {@code GOING} or
 *       {@code INTERESTED}. Somebody who can see the event but has no stake in it gets {@code 403}; after a
 *       cancellation only the hosts may post, so the thread stays readable as the record of what happened.
 *       Clients can derive the same answer from {@code EventView}: {@code canManage || viewerInvited ||
 *       viewerRsvp in (GOING, INTERESTED)}, and not cancelled unless {@code canManage}.</li>
 *   <li><b>Remove</b> — the host and co-hosts may remove anybody's entry; an author deletes their own through
 *       {@code DELETE /posts/{postId}}.</li>
 * </ul>
 * Blocks apply at both levels: blocked with the host means the event (and so the thread) is invisible, and an entry
 * whose author and the viewer have blocked each other is withheld from the page.
 *
 * <p>Entries are not fanned out to followers' home feeds, indexed for search or counted toward trending hashtags —
 * they belong to the event. See {@code PostService.create}.
 */
@RestController
@RequestMapping("/api/v1")
public class EventDiscussionController {

    private final EventDiscussionService discussions;

    public EventDiscussionController(EventDiscussionService discussions) {
        this.discussions = discussions;
    }

    @GetMapping("/events/{eventId}/discussion")
    @PermitAnonymous(reason = "A public event's page opens without an account, and its discussion is part of that "
            + "page. Every other event answers 404 exactly as GET /events/{eventId} does, and each entry still "
            + "passes the per-post gate.",
            enrichedWhenAuthenticated = true)
    public Page<PostView> thread(@PathVariable UUID eventId,
                                 @RequestParam(name = "cursor", required = false) String cursor,
                                 @RequestParam(name = "limit", required = false) Integer limit) {
        return discussions.thread(CurrentPrincipal.get(), eventId, cursor, limit);
    }

    @PostMapping("/events/{eventId}/discussion")
    @RequiresPermission(Permission.POSTS_POST_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public PostView post(@PathVariable UUID eventId, @Valid @RequestBody DiscussionPostRequest request) {
        return discussions.post(CurrentPrincipal.require(), eventId, request.body(), request.mediaAssetIds());
    }

    /** Host or co-host removes an entry. Checked in the service; the permission is the host-scoped event one. */
    @DeleteMapping("/events/{eventId}/discussion/{postId}")
    @RequiresPermission(Permission.EVENTS_EVENT_UPDATE_HOST)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void remove(@PathVariable UUID eventId, @PathVariable UUID postId) {
        discussions.remove(CurrentPrincipal.require(), eventId, postId);
    }

    /** Text and/or up to ten photos or videos; the same limits an ordinary post has. */
    public record DiscussionPostRequest(
            @Size(max = 5000) String body,
            @Size(max = 10) List<UUID> mediaAssetIds
    ) {
    }
}
