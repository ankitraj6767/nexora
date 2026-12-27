package com.nexora.messaging.web;

import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.domain.ConversationService;
import com.nexora.messaging.domain.ParticipantEntity;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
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
 * Conversations: the inbox, opening threads, and group management.
 *
 * <p>Nothing here is anonymous. Every endpoint resolves the caller's active membership first and returns
 * {@code 404 CONVERSATION_NOT_FOUND} when there is none — never {@code 403}, because confirming that a conversation
 * exists tells somebody who talks to whom.
 *
 * <h2>Nexora does not implement end-to-end encryption</h2>
 * No response field, no header and no message in this controller may suggest it does. See
 * {@code docs/security/PRIVACY_MODEL.md#messaging}.
 */
@RestController
@RequestMapping("/api/v1")
public class ConversationController {

    private final ConversationService conversations;

    public ConversationController(ConversationService conversations) {
        this.conversations = conversations;
    }

    // ------------------------------------------------------------------ read

    /**
     * The inbox, most recent activity first.
     *
     * <p>Excludes nothing on the basis of read state — an inbox that hides read conversations is not an inbox. A
     * pending first contact is included with its {@code request} field set, so a client can route it to the requests
     * surface rather than needing a second call to find out.
     */
    @GetMapping("/conversations")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_LIST_OWN)
    public List<ConversationView> inbox(
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return conversations.inbox(CurrentPrincipal.require(), before, limit);
    }

    /** Stable viewer-visible inbox pagination; the existing timestamp array remains supported. */
    @GetMapping("/conversations/page")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_LIST_OWN)
    public com.nexora.platform.pagination.Page<ConversationView> inboxPage(
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return conversations.inboxPage(CurrentPrincipal.require(), cursor, limit);
    }

    /** Search current normal inbox conversation titles and rendered participant names, not message text. */
    @GetMapping("/conversations/search")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_LIST_OWN)
    public com.nexora.platform.pagination.Page<ConversationView> searchInbox(
            @RequestParam(name = "q") String query,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "20") int limit) {
        return conversations.searchInbox(CurrentPrincipal.require(), query, cursor, limit);
    }

    @GetMapping("/conversations/{conversationId}")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_READ_MEMBER)
    public ConversationView get(@PathVariable UUID conversationId) {
        return conversations.get(CurrentPrincipal.require(), conversationId);
    }

    /**
     * How many conversations have something unread.
     *
     * <p>Conversations, not messages: "3" tells somebody what to do, "412 unread messages" does not.
     */
    @GetMapping("/conversations/unread-count")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_LIST_OWN)
    public UnreadCountResponse unreadCount() {
        return new UnreadCountResponse(
                conversations.unreadConversationCount(CurrentPrincipal.require()));
    }

    // ------------------------------------------------------------------ create

    /**
     * Opens or returns the one-to-one conversation with somebody.
     *
     * <p>Idempotent: calling it twice returns the same conversation, which is what stops two simultaneous taps from
     * splitting a history in half. Returns {@code 200} rather than {@code 201} for that reason — the common case is
     * that the conversation already existed.
     */
    @PostMapping("/conversations/direct")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_CREATE)
    public ConversationView openDirect(@Valid @RequestBody OpenDirectRequest request) {
        return conversations.openDirect(CurrentPrincipal.require(), request.userId());
    }

    /**
     * Creates a group.
     *
     * <p>{@code omittedMembers} is a count, never a list. Naming the people who could not be added would report
     * their privacy setting back to the person it was set against.
     */
    @PostMapping("/conversations/group")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public ConversationService.GroupCreated createGroup(
            @Valid @RequestBody CreateGroupRequest request) {
        return conversations.createGroup(CurrentPrincipal.require(), request.title(),
                request.memberIds());
    }

    // ------------------------------------------------------------------ group management

    @PostMapping("/conversations/{conversationId}/members")
    @RequiresPermission(Permission.MESSAGING_GROUP_MANAGE_ADMIN)
    public ConversationService.GroupCreated addMembers(
            @PathVariable UUID conversationId,
            @Valid @RequestBody AddMembersRequest request) {
        return conversations.addMembers(CurrentPrincipal.require(), conversationId,
                request.memberIds());
    }

    /**
     * Removes a member. Group admins only.
     *
     * <p>An admin cannot remove another admin: without that rule two admins can remove each other and whoever taps
     * first owns the group, and a compromised admin account could evict everybody able to undo it.
     */
    @DeleteMapping("/conversations/{conversationId}/members/{memberId}")
    @RequiresPermission(Permission.MESSAGING_GROUP_MANAGE_ADMIN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void removeMember(@PathVariable UUID conversationId, @PathVariable UUID memberId) {
        conversations.removeMember(CurrentPrincipal.require(), conversationId, memberId);
    }

    @PostMapping("/conversations/{conversationId}/members/{memberId}/promote")
    @RequiresPermission(Permission.MESSAGING_GROUP_MANAGE_ADMIN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void promote(@PathVariable UUID conversationId, @PathVariable UUID memberId) {
        conversations.promote(CurrentPrincipal.require(), conversationId, memberId);
    }

    @PatchMapping("/conversations/{conversationId}")
    @RequiresPermission(Permission.MESSAGING_GROUP_MANAGE_ADMIN)
    public ConversationView rename(@PathVariable UUID conversationId,
                                   @Valid @RequestBody RenameRequest request) {
        return conversations.rename(CurrentPrincipal.require(), conversationId, request.title());
    }

    /**
     * Leaves a conversation.
     *
     * <p>Valid for a direct conversation too, where it means "remove this from my inbox". When the last admin of a
     * group leaves, the longest-standing remaining member is promoted — a group with no admin cannot add anybody,
     * be renamed, or remove a bad actor.
     */
    @PostMapping("/conversations/{conversationId}/leave")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_LEAVE_MEMBER)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void leave(@PathVariable UUID conversationId) {
        conversations.leave(CurrentPrincipal.require(), conversationId);
    }

    // ------------------------------------------------------------------ per-member settings

    /** Mutes until an instant, or unmutes when {@code until} is absent. */
    @PatchMapping("/conversations/{conversationId}/mute")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_MUTE_MEMBER)
    public ConversationView mute(@PathVariable UUID conversationId,
                                 @RequestBody MuteRequest request) {
        return conversations.mute(CurrentPrincipal.require(), conversationId, request.until());
    }

    @PatchMapping("/conversations/{conversationId}/notification-level")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_MUTE_MEMBER)
    public ConversationView notificationLevel(
            @PathVariable UUID conversationId,
            @Valid @RequestBody NotificationLevelRequest request) {
        return conversations.setNotificationLevel(CurrentPrincipal.require(), conversationId,
                request.level());
    }

    // ------------------------------------------------------------------ payloads

    public record OpenDirectRequest(@NotNull UUID userId) {
    }

    public record CreateGroupRequest(
            @NotNull @Size(min = 1, max = 120) String title,
            @NotNull List<UUID> memberIds
    ) {
    }

    public record AddMembersRequest(@NotNull List<UUID> memberIds) {
    }

    public record RenameRequest(@NotNull @Size(min = 1, max = 120) String title) {
    }

    /** @param until null unmutes */
    public record MuteRequest(Instant until) {
    }

    public record NotificationLevelRequest(
            @NotNull ParticipantEntity.NotificationLevel level) {
    }

    public record UnreadCountResponse(long conversations) {
    }
}
