package com.nexora.messaging.web;

import com.nexora.messaging.api.MessageView;
import com.nexora.messaging.domain.MessageService;
import com.nexora.messaging.domain.PresenceService;
import com.nexora.messaging.domain.ReceiptService;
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
import java.util.Set;
import java.util.UUID;

/**
 * Messages within a conversation, plus receipts and typing.
 *
 * <h2>A filtered first message returns {@code 201}, not an error</h2>
 * When the recipient's settings put the message into their requests queue, the request succeeded: the message
 * exists and will be delivered if they accept. The response deliberately does <b>not</b> tell the sender they were
 * filtered — {@code delivered} is present for the recipient's own client after acceptance, and a client must not
 * render "you were filtered" from it. Telling a spammer they were filtered is a signal to retry from a new
 * account, which is the entire thing the silent queue avoids.
 *
 * <h2>Nexora does not implement end-to-end encryption</h2>
 * Bodies travel over TLS and are stored encrypted at the storage layer. That is not E2EE, and no field or message
 * here may imply it is. See {@code docs/security/PRIVACY_MODEL.md#messaging}.
 */
@RestController
@RequestMapping("/api/v1")
public class MessageController {

    private final MessageService messages;
    private final ReceiptService receipts;
    private final PresenceService presence;
    /**
     * The same notices the gateway publishes for its TYPING and READ frames, so a client using REST (the web app)
     * is seen typing and reading by clients holding a socket, exactly as a socket client would be.
     */
    private final com.nexora.platform.realtime.RealtimeBus bus;

    public MessageController(MessageService messages, ReceiptService receipts,
                             PresenceService presence, com.nexora.platform.realtime.RealtimeBus bus) {
        this.messages = messages;
        this.receipts = receipts;
        this.presence = presence;
        this.bus = bus;
    }

    // ------------------------------------------------------------------ read

    /**
     * A conversation's history, newest first.
     *
     * <p>Bounded below by the caller's join time: messages sent before they joined a group are not returned. That
     * bound is why re-adding a removed member does not grant them the conversation they were excluded from.
     */
    @GetMapping("/conversations/{conversationId}/messages")
    @RequiresPermission(Permission.MESSAGING_MESSAGE_READ_MEMBER)
    public List<MessageView> history(
            @PathVariable UUID conversationId,
            @RequestParam(name = "before", required = false) Instant before,
            @RequestParam(name = "limit", defaultValue = "30") int limit) {
        return messages.history(CurrentPrincipal.require(), conversationId, before, limit);
    }

    // ------------------------------------------------------------------ write

    @PostMapping("/conversations/{conversationId}/messages")
    @RequiresPermission(Permission.MESSAGING_MESSAGE_SEND_MEMBER)
    @ResponseStatus(HttpStatus.CREATED)
    public MessageService.Sent send(@PathVariable UUID conversationId,
                                    @Valid @RequestBody SendMessageRequest request) {
        return messages.send(CurrentPrincipal.require(), conversationId, request.body(),
                request.replyToMessageId(), request.mediaAssetId(), request.clientId());
    }

    /**
     * Edits a message.
     *
     * <p>{@code editedFlag} is set on the response and on every subsequent read. An edit a reader cannot see is
     * indistinguishable from gaslighting, so the marker is not optional.
     */
    @PatchMapping("/conversations/{conversationId}/messages/{messageId}")
    @RequiresPermission(Permission.MESSAGING_MESSAGE_DELETE_OWN)
    public MessageView edit(@PathVariable UUID conversationId,
                            @PathVariable UUID messageId,
                            @Valid @RequestBody EditMessageRequest request) {
        return messages.edit(CurrentPrincipal.require(), conversationId, messageId, request.body());
    }

    /**
     * Unsends a message for everyone.
     *
     * <p>Sender only, inside the configured window. The body and any attachment are cleared rather than flagged: a
     * soft delete that keeps the text is not an unsend. Somebody else's message yields {@code 404}, not
     * {@code 403} — confirming a message exists but is not yours is a disclosure.
     */
    @DeleteMapping("/conversations/{conversationId}/messages/{messageId}")
    @RequiresPermission(Permission.MESSAGING_MESSAGE_DELETE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteForEveryone(@PathVariable UUID conversationId,
                                  @PathVariable UUID messageId) {
        messages.deleteForEveryone(CurrentPrincipal.require(), conversationId, messageId);
    }

    /**
     * Hides a message for the caller only.
     *
     * <p>Everyone else's copy is untouched, because it is theirs. Valid on somebody else's message — "delete for me"
     * on a message you did not send is the normal case.
     */
    @PostMapping("/conversations/{conversationId}/messages/{messageId}/hide")
    @RequiresPermission(Permission.MESSAGING_MESSAGE_DELETE_FOR_SELF)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteForSelf(@PathVariable UUID conversationId, @PathVariable UUID messageId) {
        messages.deleteForSelf(CurrentPrincipal.require(), conversationId, messageId);
    }

    // ------------------------------------------------------------------ receipts

    /**
     * Marks the conversation read up to a message.
     *
     * <p>Always advances the caller's own unread marker. Only writes per-message receipts when the caller shares
     * them — {@code READ_RECEIPTS} governs what other people learn, not whether you can clear your own badge.
     */
    @PostMapping("/conversations/{conversationId}/read")
    @RequiresPermission(Permission.MESSAGING_RECEIPT_WRITE_OWN)
    public ReadResponse markRead(@PathVariable UUID conversationId,
                                 @Valid @RequestBody MarkReadRequest request) {
        com.nexora.platform.security.NexoraPrincipal actor = CurrentPrincipal.require();
        int written = receipts.markRead(actor, conversationId, request.throughMessageId());
        if (written > 0) {
            // Only when a receipt was written: READ_RECEIPTS off means nobody else may be told.
            bus.publish(com.nexora.platform.realtime.RealtimeNotice.of("RECEIPT",
                    com.nexora.platform.realtime.RealtimeChannel.conversation(conversationId), actor.userId(),
                    java.util.Map.of("messageId", request.throughMessageId().toString(),
                            "userId", actor.userId().toString(), "state", "READ")));
        }
        return new ReadResponse(written);
    }

    @PostMapping("/conversations/{conversationId}/messages/{messageId}/delivered")
    @RequiresPermission(Permission.MESSAGING_RECEIPT_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void markDelivered(@PathVariable UUID conversationId, @PathVariable UUID messageId) {
        receipts.markDelivered(CurrentPrincipal.require(), conversationId, messageId);
    }

    // ------------------------------------------------------------------ typing and presence

    /**
     * Signals that the caller is typing. Expires on its own after a few seconds.
     *
     * <p>A no-op when the caller has {@code TYPING_INDICATORS} off — nothing is written, rather than written and
     * filtered on read. Filtering at read time would leave the signal in Redis for a future reader to forget.
     */
    @PostMapping("/conversations/{conversationId}/typing")
    @RequiresPermission(Permission.MESSAGING_TYPING_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void startTyping(@PathVariable UUID conversationId) {
        com.nexora.platform.security.NexoraPrincipal actor = CurrentPrincipal.require();
        // Announced only when a signal was written; TYPING_INDICATORS off writes nothing.
        if (presence.startTyping(actor, conversationId)) {
            bus.publish(com.nexora.platform.realtime.RealtimeNotice.of("TYPING",
                    com.nexora.platform.realtime.RealtimeChannel.conversation(conversationId), actor.userId(),
                    java.util.Map.of("userId", actor.userId().toString())));
        }
    }

    @DeleteMapping("/conversations/{conversationId}/typing")
    @RequiresPermission(Permission.MESSAGING_TYPING_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void stopTyping(@PathVariable UUID conversationId) {
        presence.stopTyping(CurrentPrincipal.require(), conversationId);
    }

    /** Who is typing. Empty when the caller has their own indicator off — the setting is reciprocal. */
    @GetMapping("/conversations/{conversationId}/typing")
    @RequiresPermission(Permission.MESSAGING_MESSAGE_READ_MEMBER)
    public TypingResponse typing(@PathVariable UUID conversationId) {
        Set<UUID> typing = presence.typing(CurrentPrincipal.require(), conversationId);
        return new TypingResponse(List.copyOf(typing));
    }

    /**
     * Heartbeat, marking the caller online.
     *
     * <p>An HTTP endpoint as well as a realtime frame, because a web client that has not opened a socket still needs
     * to appear online, and because polling this is a reasonable fallback on a network where sockets do not survive.
     */
    @PostMapping("/presence/heartbeat")
    @RequiresPermission(Permission.MESSAGING_TYPING_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void heartbeat() {
        presence.heartbeat(CurrentPrincipal.require());
    }

    @DeleteMapping("/presence")
    @RequiresPermission(Permission.MESSAGING_TYPING_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void goOffline() {
        presence.goOffline(CurrentPrincipal.require());
    }

    /**
     * Presence for a set of accounts, each filtered by their own settings.
     *
     * <p>A {@code POST} despite being a read, because the id list is unbounded in principle and belongs in a body
     * rather than a query string. Every requested id appears in the response: an account that hides presence maps to
     * {@code visible: false} rather than being absent, so a client cannot infer the setting from a missing key.
     */
    @PostMapping("/presence/query")
    @RequiresPermission(Permission.MESSAGING_CONVERSATION_LIST_OWN)
    public java.util.Map<UUID, PresenceService.Presence> presenceOf(
            @Valid @RequestBody PresenceQueryRequest request) {
        return presence.presenceOf(CurrentPrincipal.require(), request.userIds());
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param clientId a token the sender's client generates, echoed back on the response and the realtime frame so
     *                 an optimistic bubble reconciles with the server id instead of rendering twice
     */
    public record SendMessageRequest(
            @Size(max = 4000) String body,
            UUID replyToMessageId,
            UUID mediaAssetId,
            @Size(max = 64) String clientId
    ) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "SendMessageRequest[bodyLength=%d, replyTo=%s, media=%s]"
                    .formatted(body == null ? 0 : body.length(), replyToMessageId, mediaAssetId);
        }
    }

    public record EditMessageRequest(@NotNull @Size(min = 1, max = 4000) String body) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "EditMessageRequest[bodyLength=%d]".formatted(body == null ? 0 : body.length());
        }
    }

    public record MarkReadRequest(@NotNull UUID throughMessageId) {
    }

    /** @param receiptsWritten zero when the caller does not share read receipts */
    public record ReadResponse(int receiptsWritten) {
    }

    public record TypingResponse(List<UUID> userIds) {
    }

    public record PresenceQueryRequest(@NotNull @Size(max = 200) List<UUID> userIds) {
    }
}
