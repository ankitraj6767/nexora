package com.nexora.messaging.web;

import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.domain.MessageRequestService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * The message request queue: first contact from somebody outside your circle.
 *
 * <p>A separate surface from the inbox on purpose. Mixing unsolicited contact in with real conversations is what the
 * queue exists to prevent — the point is that the recipient makes one decision in one place rather than being
 * interrupted by each message.
 *
 * <h2>Declining returns {@code 204} and tells the requester nothing</h2>
 * No notification, no event, no state the requester can observe. From their side a decline is indistinguishable
 * from a message that was delivered and ignored. That is deliberate: telling somebody they were declined is a signal
 * to retry from a new account, and the people who would act on that signal are the ones this queue is for. The cost
 * — a well-meaning stranger never learns why they got no reply — is real and is the smaller one.
 */
@RestController
@RequestMapping("/api/v1")
public class MessageRequestController {

    private final MessageRequestService requests;

    public MessageRequestController(MessageRequestService requests) {
        this.requests = requests;
    }

    /** The caller's pending incoming requests, newest first. */
    @GetMapping("/message-requests")
    @RequiresPermission(Permission.MESSAGING_REQUEST_MANAGE_OWN)
    public List<ConversationView> pending() {
        return requests.pending(CurrentPrincipal.require());
    }

    /**
     * How many requests are waiting.
     *
     * <p>Separate from the conversation unread count and never folded into it: a request badge and an unread badge
     * mean different things, and merging them would put unsolicited contact into the number somebody checks to see
     * whether their friends have replied.
     */
    @GetMapping("/message-requests/count")
    @RequiresPermission(Permission.MESSAGING_REQUEST_MANAGE_OWN)
    public PendingCountResponse count() {
        return new PendingCountResponse(requests.pendingCount(CurrentPrincipal.require()));
    }

    /**
     * Accepts a request, releasing everything the requester has already sent.
     *
     * <p>Idempotent. Accepting twice returns the conversation rather than failing, because a double tap on a flaky
     * connection is not an error the user can do anything about.
     */
    @PostMapping("/message-requests/{requestId}/accept")
    @RequiresPermission(Permission.MESSAGING_REQUEST_MANAGE_OWN)
    public ConversationView accept(@PathVariable UUID requestId) {
        return requests.accept(CurrentPrincipal.require(), requestId);
    }

    /**
     * Declines a request. Silent and permanent.
     *
     * <p>The conversation leaves the caller's surfaces and the requester cannot reopen it — {@code openDirect}
     * refuses a pair with a declined request, which is what stops the decline from being defeated by tapping
     * "Message" again.
     */
    @PostMapping("/message-requests/{requestId}/decline")
    @RequiresPermission(Permission.MESSAGING_REQUEST_MANAGE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void decline(@PathVariable UUID requestId) {
        requests.decline(CurrentPrincipal.require(), requestId);
    }

    public record PendingCountResponse(long pending) {
    }
}
