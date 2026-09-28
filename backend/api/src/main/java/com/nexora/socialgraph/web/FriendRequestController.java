package com.nexora.socialgraph.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.socialgraph.domain.FriendRequestEntity;
import com.nexora.socialgraph.domain.FriendRequestService;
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

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Friend requests, friendships and friends lists.
 *
 * <h2>Why the request lists never include a decline</h2>
 * {@code /incoming} and {@code /outgoing} return only {@code PENDING} rows. A requester polling their own
 * outgoing list must not be able to watch a request turn into {@code DECLINED}; the row simply leaves the
 * list, which is the same thing the caller sees when the addressee has not acted yet and the request has
 * aged out of the page. Declining stays unobservable.
 *
 * <h2>Ids, not hydrated profiles</h2>
 * These endpoints return user ids and timestamps. Names and avatars come from the profiles API. That keeps
 * {@code socialgraph} independent of {@code profiles} — the module dependency runs the other way — and it is
 * what a BFF wants anyway, since it already caches profile summaries across every surface that shows a face.
 */
@RestController
@RequestMapping("/api/v1/graph")
public class FriendRequestController {

    private final FriendRequestService friends;

    public FriendRequestController(FriendRequestService friends) {
        this.friends = friends;
    }

    // ------------------------------------------------------------------ write

    /**
     * Sends a friend request.
     *
     * <p>Responds {@code 201} with {@code state: "ACCEPTED"} when the target had already sent one to the
     * caller — both sides want it, so the call completes the friendship rather than creating a mirrored
     * second request.
     */
    @PostMapping("/friend-requests/{targetId}")
    @RequiresPermission(Permission.USERS_FRIEND_REQUEST_WRITE_OWN)
    @ResponseStatus(HttpStatus.CREATED)
    public SendResponse send(@PathVariable UUID targetId,
                             @RequestBody(required = false) SendRequest body) {
        var outcome = friends.send(CurrentPrincipal.require(), targetId,
                body == null ? null : body.message());
        return new SendResponse(outcome.requestId(), outcome.state());
    }

    @PostMapping("/friend-requests/{requestId}/accept")
    @RequiresPermission(Permission.USERS_FRIEND_REQUEST_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void accept(@PathVariable UUID requestId) {
        friends.accept(CurrentPrincipal.require(), requestId);
    }

    @PostMapping("/friend-requests/{requestId}/decline")
    @RequiresPermission(Permission.USERS_FRIEND_REQUEST_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void decline(@PathVariable UUID requestId) {
        friends.decline(CurrentPrincipal.require(), requestId);
    }

    /** Withdraws a request the caller sent. */
    @DeleteMapping("/friend-requests/{requestId}")
    @RequiresPermission(Permission.USERS_FRIEND_REQUEST_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void cancel(@PathVariable UUID requestId) {
        friends.cancel(CurrentPrincipal.require(), requestId);
    }

    /** Ends a friendship. Also drops close-friend grants both ways. */
    @DeleteMapping("/friends/{targetId}")
    @RequiresPermission(Permission.USERS_FRIEND_REQUEST_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unfriend(@PathVariable UUID targetId) {
        friends.unfriend(CurrentPrincipal.require(), targetId);
    }

    // ------------------------------------------------------------------ read

    @GetMapping("/friend-requests/incoming")
    @RequiresPermission(Permission.USERS_FRIEND_REQUEST_WRITE_OWN)
    public List<RequestView> incoming(
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return friends.incoming(CurrentPrincipal.require(), before, limit).stream()
                .map(RequestView::incoming)
                .toList();
    }

    @GetMapping("/friend-requests/outgoing")
    @RequiresPermission(Permission.USERS_FRIEND_REQUEST_WRITE_OWN)
    public List<RequestView> outgoing(
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return friends.outgoing(CurrentPrincipal.require(), before, limit).stream()
                .map(RequestView::outgoing)
                .toList();
    }

    /** Count for the incoming tray badge. */
    @GetMapping("/friend-requests/incoming/count")
    @RequiresPermission(Permission.USERS_FRIEND_REQUEST_WRITE_OWN)
    public CountResponse incomingCount() {
        return new CountResponse(friends.incomingCount(CurrentPrincipal.require()));
    }

    /**
     * An account's friends.
     *
     * <p>Gated by that account's {@code FRIENDS_LIST_VISIBILITY}, which defaults to {@code FRIENDS} — so by
     * default only friends see the list, and a stranger gets {@code FRIENDS_LIST_PRIVATE} rather than an
     * empty array. An empty array would be a lie a client renders as "no friends".
     */
    @GetMapping("/friends/{targetId}")
    @RequiresPermission(Permission.USERS_FRIENDLIST_READ)
    public List<FriendView> friendsOf(@PathVariable UUID targetId,
                                      @RequestParam(name = "before", required = false) Instant before,
                                      @RequestParam(name = "beforeId", required = false) UUID beforeId,
                                      @RequestParam(name = "limit", defaultValue = "20") int limit) {
        // Keyset on the previous page's last (since, userId); see FriendRequestService#friendsOf. Still a bare
        // array, so a client that never sends a cursor is unaffected.
        return friends.friendsOf(CurrentPrincipal.require(), targetId, before, beforeId, limit).stream()
                .map(f -> new FriendView(f.userId(), f.since()))
                .toList();
    }

    // ------------------------------------------------------------------ payloads

    /** @param message optional note, at most 300 characters */
    public record SendRequest(@Size(max = 300) String message) {
    }

    /**
     * @param state {@code PENDING}, or {@code ACCEPTED} when this call completed a mutual request
     */
    public record SendResponse(UUID requestId, FriendRequestEntity.State state) {
    }

    /**
     * One pending request.
     *
     * @param userId    the other party — the requester on an incoming row, the addressee on an outgoing one
     * @param message   the requester's note, if they left one
     * @param createdAt also the {@code before} cursor for the next page
     */
    public record RequestView(UUID requestId, UUID userId, String message, Instant createdAt) {

        static RequestView incoming(FriendRequestEntity r) {
            return new RequestView(r.getId(), r.getRequesterId(), r.getMessage(), r.getCreatedAt());
        }

        static RequestView outgoing(FriendRequestEntity r) {
            return new RequestView(r.getId(), r.getAddresseeId(), r.getMessage(), r.getCreatedAt());
        }
    }

    public record FriendView(UUID userId, Instant since) {
    }

    public record CountResponse(long count) {
    }
}
