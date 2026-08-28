package com.nexora.messaging.api;

/**
 * The state of a first-contact message request.
 *
 * <p>Mirrors the {@code messaging_request_state_valid} check constraint.
 *
 * <h2>{@code DECLINED} is silent, and permanent</h2>
 * Declining does not notify the requester and does not look different to them from a message that was
 * delivered and ignored. That asymmetry is the control: telling somebody they were declined turns a decline
 * into a signal to retry from a new account, which is the exact behaviour the request queue exists to stop.
 * It also means a declined state must block further requests on the same conversation rather than merely
 * record a past decision — {@code messaging_request} is therefore {@code UNIQUE (conversation_id,
 * recipient_id)}, so a second attempt collides with the decline instead of creating a fresh pending row.
 */
public enum MessageRequestState {

    /**
     * Delivered nowhere yet. Stored, invisible to the recipient's inbox badge and push, and previewable only
     * from the requests surface.
     */
    PENDING,

    /** The recipient allowed it. The backlog becomes deliverable and the conversation behaves normally. */
    ACCEPTED,

    /** The recipient refused. The requester is not told. See the class comment. */
    DECLINED;

    public boolean isPending() {
        return this == PENDING;
    }

    /**
     * Whether messages in this conversation may be delivered — notified, badged, pushed.
     *
     * <p>Note that {@code DECLINED} is not merely "not accepted": a declined request must never become
     * deliverable, so this cannot be written as {@code != PENDING}.
     */
    public boolean isDeliverable() {
        return this == ACCEPTED;
    }
}
