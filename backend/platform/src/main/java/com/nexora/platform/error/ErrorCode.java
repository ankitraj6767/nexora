package com.nexora.platform.error;

import org.springframework.http.HttpStatus;

/**
 * Every error a client can receive.
 *
 * <p>Clients branch on the {@code code} string, never on the message — the message is localised and
 * may change, the code never does. Documented in {@code docs/api/API_SPEC.md} §4, and
 * {@code ErrorCodeDocumentationTest} fails the build if an enum constant is missing from that table.
 *
 * <h2>The 404-over-403 rule</h2>
 * Where the mere existence of a resource is private, denial returns {@code 404} with the resource's
 * not-found code — not {@code 403}. A {@code 403} on a private post confirms the post exists, which
 * is itself the leak. See {@code docs/architecture/adr/0007-authorization-in-the-backend.md}.
 *
 * <h2>Message discipline</h2>
 * The default message here is a safe, user-presentable English fallback. Localised copy is resolved
 * from {@code messages_<locale>.properties} by key {@code error.<CODE>}. Neither ever contains
 * internal detail, a stack trace, a SQL fragment, or the name of a dependency.
 */
public enum ErrorCode {

    // ---------------------------------------------------------------- 400 validation
    VALIDATION_FAILED(HttpStatus.BAD_REQUEST, "Some of the information you entered isn't valid."),
    MALFORMED_REQUEST(HttpStatus.BAD_REQUEST, "We couldn't read that request."),
    INVALID_CURSOR(HttpStatus.BAD_REQUEST, "This page link is no longer valid. Please reload."),
    UNKNOWN_FIELD(HttpStatus.BAD_REQUEST, "That request contained a field we don't recognise."),
    JUSTIFICATION_REQUIRED(HttpStatus.BAD_REQUEST, "A justification is required for this action."),
    TOKEN_INVALID(HttpStatus.BAD_REQUEST, "This link has already been used or is not valid."),
    TOKEN_EXPIRED(HttpStatus.BAD_REQUEST, "This link has expired. Please request a new one."),

    // ---------------------------------------------------------------- 401 authentication
    UNAUTHENTICATED(HttpStatus.UNAUTHORIZED, "Please sign in to continue."),
    INVALID_CREDENTIALS(HttpStatus.UNAUTHORIZED, "That email or password is incorrect."),
    ACCESS_TOKEN_EXPIRED(HttpStatus.UNAUTHORIZED, "Your session expired. Refreshing…"),
    SESSION_REVOKED(HttpStatus.UNAUTHORIZED, "You've been signed out. Please sign in again."),
    OTP_INVALID(HttpStatus.UNAUTHORIZED, "That code isn't correct."),
    OTP_EXPIRED(HttpStatus.UNAUTHORIZED, "That code has expired. We can send a new one."),
    /** A Google or Apple response we could not verify: a bad or foreign ID token, a spent nonce, a refused code. */
    OAUTH_FAILED(HttpStatus.UNAUTHORIZED, "We couldn't confirm that sign-in. Please try again."),
    /**
     * A passwordless passkey sign-in that did not verify, for any reason: an unknown, spent or expired ceremony, a
     * credential this deployment does not hold, a user handle that does not match, a bad signature or a counter that
     * went backwards. One code for all of them, so the route cannot be used to learn which credentials exist.
     */
    PASSKEY_NOT_ACCEPTED(HttpStatus.UNAUTHORIZED, "That passkey couldn't be used to sign in."),

    // ---------------------------------------------------------------- 403 authorization
    FORBIDDEN(HttpStatus.FORBIDDEN, "You don't have permission to do that."),
    MFA_REQUIRED(HttpStatus.FORBIDDEN, "Two-factor authentication is required."),
    STEP_UP_REQUIRED(HttpStatus.FORBIDDEN, "Please confirm it's you before continuing."),
    ACCOUNT_RESTRICTED(HttpStatus.FORBIDDEN, "This action isn't available on your account right now."),
    ACCOUNT_SUSPENDED(HttpStatus.FORBIDDEN, "Your account is suspended."),
    TRUST_LEVEL_TOO_LOW(HttpStatus.FORBIDDEN, "Verify your email or phone to use this."),
    CASE_NOT_ASSIGNED(HttpStatus.FORBIDDEN, "This case isn't assigned to you."),
    MESSAGE_NOT_PERMITTED(HttpStatus.FORBIDDEN, "This person doesn't accept messages from you."),
    MESSAGE_BLOCKED_LINK_POLICY(HttpStatus.FORBIDDEN, "We couldn't send that — it contains a blocked link."),
    COMMENT_NOT_PERMITTED(HttpStatus.FORBIDDEN, "Comments are limited on this post."),
    /**
     * The edit window on a comment has passed.
     *
     * <p>A {@code 403} rather than a {@code 409}, because nothing about the comment conflicts — the caller is
     * simply no longer allowed. The window exists so that a comment somebody replied to cannot be rewritten into
     * something else underneath the reply, which is the manoeuvre an unlimited edit affords.
     *
     * <p>{@code GET /meta/config} publishes {@code commentEditWindowSeconds}, so a client can hide the control
     * before it is used rather than offering an edit that will be refused.
     */
    COMMENT_EDIT_WINDOW_PASSED(HttpStatus.FORBIDDEN, "It's too late to edit this comment."),
    FOLLOW_NOT_PERMITTED(HttpStatus.FORBIDDEN, "You can't follow this account."),
    FRIEND_REQUEST_NOT_PERMITTED(HttpStatus.FORBIDDEN, "You can't send a friend request to this account."),
    TAG_NOT_PERMITTED(HttpStatus.FORBIDDEN, "This person doesn't allow tags from you."),
    GROUP_ADD_NOT_PERMITTED(HttpStatus.FORBIDDEN, "You can't add this person to a group."),
    /**
     * The invitee's {@code WHO_CAN_INVITE_TO_EVENT} refuses this host.
     *
     * <p>Never reaches a client on the batch invite path, which skips a refused invitee and reports them in the
     * receipt's {@code skipped} count instead of failing the whole request. It exists so the privacy decision that
     * caused the skip names the right rule in the logs — a skip attributed to {@code GROUP_ADD_NOT_PERMITTED}
     * sends an operator to the messaging settings to explain an event problem.
     */
    EVENT_INVITE_NOT_PERMITTED(HttpStatus.FORBIDDEN, "This person doesn't accept event invitations from you."),
    FRIENDS_LIST_PRIVATE(HttpStatus.FORBIDDEN, "This person's friends list is private."),
    FOLLOWING_LIST_PRIVATE(HttpStatus.FORBIDDEN, "This person's following list is private."),
    FOLLOWERS_LIST_PRIVATE(HttpStatus.FORBIDDEN, "This person's followers list is private."),
    /** {@code PROFILE_COMMUNITIES_VISIBILITY} withholds the profile's Communities tab from this viewer. */
    COMMUNITIES_LIST_PRIVATE(HttpStatus.FORBIDDEN, "This person's communities are private."),
    AGE_RESTRICTED(HttpStatus.FORBIDDEN, "This content is limited to adult accounts."),
    LINK_NOT_PERMITTED_YET(HttpStatus.FORBIDDEN, "Verify your email or phone to include links."),
    /**
     * The author turned resharing off for this post.
     *
     * <p>A {@code 403} rather than the {@code 404} this file's rule prefers, and the exception is
     * deliberate. The 404-over-403 rule exists so an error cannot become an existence oracle — but by the
     * time this is reachable the caller has already passed the visibility gate and is looking at the post.
     * Hiding it would tell them the post vanished, which is false and worse: they would retry.
     */
    RESHARE_NOT_PERMITTED(HttpStatus.FORBIDDEN, "The author turned off resharing for this post."),

    // ---------------------------------------------------------------- 404 not found (or private)
    NOT_FOUND(HttpStatus.NOT_FOUND, "We couldn't find that."),
    USER_NOT_FOUND(HttpStatus.NOT_FOUND, "This account isn't available."),
    POST_NOT_FOUND(HttpStatus.NOT_FOUND, "This post is no longer available."),
    COMMENT_NOT_FOUND(HttpStatus.NOT_FOUND, "This comment is no longer available."),
    STORY_NOT_FOUND(HttpStatus.NOT_FOUND, "This story is no longer available."),
    POLL_NOT_FOUND(HttpStatus.NOT_FOUND, "This poll is no longer available."),
    MEDIA_NOT_FOUND(HttpStatus.NOT_FOUND, "This media is no longer available."),
    CONVERSATION_NOT_FOUND(HttpStatus.NOT_FOUND, "This conversation isn't available."),
    MESSAGE_NOT_FOUND(HttpStatus.NOT_FOUND, "This message is no longer available."),
    COMMUNITY_NOT_FOUND(HttpStatus.NOT_FOUND, "This community isn't available."),
    PAGE_NOT_FOUND(HttpStatus.NOT_FOUND, "This page isn't available."),
    EVENT_NOT_FOUND(HttpStatus.NOT_FOUND, "This event isn't available."),
    CASE_NOT_FOUND(HttpStatus.NOT_FOUND, "This case isn't available."),
    REPORT_NOT_FOUND(HttpStatus.NOT_FOUND, "This report isn't available."),
    APPEAL_NOT_FOUND(HttpStatus.NOT_FOUND, "This appeal isn't available."),
    NOTIFICATION_NOT_FOUND(HttpStatus.NOT_FOUND, "This notification is no longer available."),
    FRIEND_REQUEST_NOT_FOUND(HttpStatus.NOT_FOUND, "This friend request is no longer available."),

    // ---------------------------------------------------------------- 409 conflict
    CONFLICT(HttpStatus.CONFLICT, "That conflicts with something that already exists."),
    HANDLE_TAKEN(HttpStatus.CONFLICT, "That username is taken."),
    HANDLE_RESERVED(HttpStatus.CONFLICT, "That username isn't available."),
    SLUG_TAKEN(HttpStatus.CONFLICT, "That address is already in use."),
    ALREADY_FOLLOWING(HttpStatus.CONFLICT, "You already follow this account."),
    ALREADY_FRIENDS(HttpStatus.CONFLICT, "You're already friends with this account."),
    ALREADY_MEMBER(HttpStatus.CONFLICT, "You're already a member."),
    REQUEST_ALREADY_PENDING(HttpStatus.CONFLICT, "You've already sent a request."),
    ALREADY_REPORTED(HttpStatus.CONFLICT, "You've already reported this."),
    /**
     * A single-choice poll that this account has already voted in.
     *
     * <p>Distinct from {@link #CONFLICT} so a client can offer "change your vote" rather than a generic
     * failure — and distinct from {@link #POLL_CLOSED}, because one is recoverable by the user and the
     * other is not.
     */
    POLL_ALREADY_VOTED(HttpStatus.CONFLICT, "You've already voted in this poll."),
    CONTACT_ALREADY_VERIFIED(HttpStatus.CONFLICT, "That's already verified."),
    /**
     * A first Google/Apple sign-in whose verified email already belongs to an account. Never linked automatically:
     * the owner signs in the usual way and connects the provider from Security settings.
     */
    OAUTH_LINK_REQUIRED(HttpStatus.CONFLICT,
            "An account already uses this email. Sign in with it, then connect this in Security settings."),
    CASE_LOCKED(HttpStatus.CONFLICT, "Another reviewer is working on this case."),
    APPROVAL_REQUIRED(HttpStatus.CONFLICT, "This action needs a second approver."),
    IDEMPOTENCY_KEY_REUSED(HttpStatus.CONFLICT, "That request was already made with different details."),

    // ---------------------------------------------------------------- 410 / 413 / 415
    GONE(HttpStatus.GONE, "That's no longer available."),
    STORY_EXPIRED(HttpStatus.GONE, "This story has expired."),
    /**
     * Voting closed.
     *
     * <p>{@code 410 Gone} rather than {@code 409 Conflict}: the poll is still readable and its results are
     * still shown, but the ability to vote has permanently ceased to exist. A conflict would imply that
     * retrying differently could work.
     */
    POLL_CLOSED(HttpStatus.GONE, "Voting on this poll has closed."),
    PAYLOAD_TOO_LARGE(HttpStatus.CONTENT_TOO_LARGE, "That file is too large."),
    UNSUPPORTED_MEDIA_TYPE(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "We don't support that file type."),

    // ---------------------------------------------------------------- 422 semantic
    UNPROCESSABLE(HttpStatus.UNPROCESSABLE_CONTENT, "We couldn't process that."),
    SETTING_CONFLICT(HttpStatus.UNPROCESSABLE_CONTENT, "Those settings can't be combined."),
    MEDIA_REJECTED(HttpStatus.UNPROCESSABLE_CONTENT, "We couldn't process that file."),
    AGGREGATE_MINIMUM_NOT_MET(HttpStatus.UNPROCESSABLE_CONTENT, "Not enough data to show a result."),
    ROW_CAP_EXCEEDED(HttpStatus.UNPROCESSABLE_CONTENT, "That would return too many rows."),
    AGE_REQUIREMENT_NOT_MET(HttpStatus.UNPROCESSABLE_CONTENT, "You need to be 13 or older to use Nexora."),
    CONTACT_NOT_ACCEPTED(HttpStatus.UNPROCESSABLE_CONTENT, "We can't use that address or number."),
    /**
     * A contact change was attempted inside the cooling period after the previous one.
     *
     * <p>Not {@code RATE_LIMITED}. A 429 says "you are going too fast, try again shortly" and invites a
     * retry loop; this is a product rule measured in days, and the client should show the date rather than
     * a spinner. The response carries {@code retryAfterSeconds} in {@code meta} so it can.
     */
    CONTACT_CHANGE_TOO_SOON(HttpStatus.UNPROCESSABLE_CONTENT,
            "You changed this recently. For your security, you'll need to wait a little longer."),
    PASSWORD_BREACHED(HttpStatus.UNPROCESSABLE_CONTENT,
            "This password has appeared in a known data breach. Please choose another."),
    PASSWORD_REUSED(HttpStatus.UNPROCESSABLE_CONTENT, "That's the same as your current password."),
    /**
     * A post, comment or message carried a link to a domain on the BLOCKED reputation list.
     *
     * <p>422 rather than 403: the author may write here, the content may not be stored as written. The blocked
     * domain is in {@code error.meta.domain} so a composer can point at the offending link instead of making the
     * author guess. Distinct from {@link #LINK_NOT_PERMITTED_YET}, which is about the account, not the link.
     */
    LINK_BLOCKED(HttpStatus.UNPROCESSABLE_CONTENT, "That link can't be shared on Nexora."),

    // ---------------------------------------------------------------- 426 / 429 / 451
    APP_VERSION_UNSUPPORTED(HttpStatus.UPGRADE_REQUIRED, "Please update Nexora to continue."),
    RATE_LIMITED(HttpStatus.TOO_MANY_REQUESTS, "You're doing that a lot. Please try again shortly."),
    FOLLOW_CHURN_BLOCKED(HttpStatus.TOO_MANY_REQUESTS, "You've followed and unfollowed this account too often."),
    REVIEW_RATE_EXCEEDED(HttpStatus.TOO_MANY_REQUESTS, "Take a break — you've reviewed a lot recently."),
    UNAVAILABLE_FOR_LEGAL_REASONS(HttpStatus.valueOf(451), "This content isn't available in your region."),

    // ---------------------------------------------------------------- 5xx
    INTERNAL_ERROR(HttpStatus.INTERNAL_SERVER_ERROR, "Something went wrong on our side."),
    AUDIT_WRITE_FAILED(HttpStatus.INTERNAL_SERVER_ERROR, "We couldn't complete that securely. Nothing was changed."),
    NOT_IMPLEMENTED(HttpStatus.NOT_IMPLEMENTED, "That isn't available yet."),
    DEPENDENCY_UNAVAILABLE(HttpStatus.SERVICE_UNAVAILABLE, "We're having trouble right now. Please try again."),
    SEARCH_UNAVAILABLE(HttpStatus.SERVICE_UNAVAILABLE, "Search is temporarily unavailable."),
    MEDIA_PROCESSING_FAILED(HttpStatus.SERVICE_UNAVAILABLE, "We couldn't finish processing that file."),
    IDEMPOTENCY_UNAVAILABLE(HttpStatus.SERVICE_UNAVAILABLE, "We can't safely complete that right now."),
    READ_ONLY_MODE(HttpStatus.SERVICE_UNAVAILABLE, "Nexora is read-only for a few minutes.");

    private final HttpStatus status;
    private final String defaultMessage;

    ErrorCode(HttpStatus status, String defaultMessage) {
        this.status = status;
        this.defaultMessage = defaultMessage;
    }

    public HttpStatus status() {
        return status;
    }

    public String defaultMessage() {
        return defaultMessage;
    }

    /** Message-bundle key, e.g. {@code error.POST_NOT_FOUND}. */
    public String messageKey() {
        return "error." + name();
    }

    /** True when this code must never carry detail beyond code, message and requestId. */
    public boolean isServerError() {
        return status.is5xxServerError();
    }
}
