package com.nexora.platform.ratelimit;

import java.time.Duration;

/**
 * A named rate-limit policy.
 *
 * <p>Policies live in configuration, not in controllers, so that a limit can be tuned during an
 * incident without a deploy (brief §35, §55). {@code config:ratelimit:write} is bounded: a limiter may
 * not be raised above 10× its documented baseline, and it cannot be disabled through configuration at
 * all — that requires a kill switch and an incident reference.
 *
 * <h2>Fail mode</h2>
 * {@link FailMode} is the important field. When Redis is unavailable a limiter must choose, and the
 * right choice differs by call site:
 *
 * <ul>
 *   <li>{@link FailMode#CLOSED} for login, OTP, signup, password reset and MFA verification. Being
 *       briefly unavailable is much better than permitting unlimited credential stuffing. The cost of
 *       failing open here is unbounded.</li>
 *   <li>{@link FailMode#OPEN} for read budgets and product limits. Denying every read because a cache
 *       is down would turn a latency incident into an outage, and the abuse it would prevent is
 *       bounded and detectable after the fact.</li>
 * </ul>
 *
 * <p>This distinction is recorded in {@code adr/0003} and asserted by {@code RedisDownDegradationTest}.
 *
 * @param name       stable identifier, used as the Redis key prefix and the metric tag
 * @param capacity   burst size — the most that can be spent at once
 * @param refill     tokens added per {@code refillPeriod}
 * @param window     the refill period
 * @param failMode   what to do when Redis is unavailable
 * @param baseline   the documented capacity, so runtime changes can be bounded to 10× of it
 */
public record RateLimitPolicy(
        String name,
        long capacity,
        long refill,
        Duration window,
        FailMode failMode,
        long baseline
) {

    public enum FailMode {
        /** Reject when the limiter cannot be consulted. Security-critical paths. */
        CLOSED,
        /** Allow, log and count when the limiter cannot be consulted. Product paths. */
        OPEN
    }

    public static RateLimitPolicy closed(String name, long capacity, Duration window) {
        return new RateLimitPolicy(name, capacity, capacity, window, FailMode.CLOSED, capacity);
    }

    public static RateLimitPolicy open(String name, long capacity, Duration window) {
        return new RateLimitPolicy(name, capacity, capacity, window, FailMode.OPEN, capacity);
    }

    /**
     * Returns a copy with a new capacity, refusing anything above 10× the baseline.
     *
     * <p>The bound exists because "raise the limit" is the first instinct during an incident, and an
     * unbounded raise is indistinguishable from turning the control off.
     */
    public RateLimitPolicy withCapacity(long newCapacity) {
        if (newCapacity <= 0) {
            throw new IllegalArgumentException(
                    "Rate limit capacity must be positive; use a kill switch to disable a limiter.");
        }
        if (newCapacity > baseline * 10) {
            throw new IllegalArgumentException(
                    "Rate limit %s cannot exceed 10x its baseline of %d (requested %d)."
                            .formatted(name, baseline, newCapacity));
        }
        return new RateLimitPolicy(name, newCapacity, newCapacity, window, failMode, baseline);
    }

    // ------------------------------------------------------------------ baselines
    // Numbers match docs/security/THREAT_MODEL.md section 9.3. Changing one here requires changing
    // that table in the same pull request.

    /** Per-account login failures. Progressive lockout is applied on top of this. */
    public static final RateLimitPolicy LOGIN_PER_ACCOUNT =
            closed("login.account", 5, Duration.ofMinutes(15));
    public static final RateLimitPolicy LOGIN_PER_IP =
            closed("login.ip", 20, Duration.ofMinutes(10));
    public static final RateLimitPolicy SIGNUP_PER_IP =
            closed("signup.ip", 3, Duration.ofHours(1));
    public static final RateLimitPolicy SIGNUP_PER_SUBNET =
            closed("signup.subnet", 10, Duration.ofHours(1));
    public static final RateLimitPolicy PASSWORD_RESET =
            closed("password-reset", 3, Duration.ofHours(1));
    /**
     * Re-confirming the current password from inside an authenticated session.
     *
     * <p>Separate from {@link #LOGIN_PER_ACCOUNT} because the two protect different things. A login limit
     * exists to stop credential stuffing from outside; this exists because each attempt costs an Argon2
     * verify, which makes any endpoint that performs one per call a CPU amplifier for whoever already holds a
     * session. Sharing the login bucket would also mean a fat-fingered deletion confirmation locked somebody
     * out of signing in.
     */
    public static final RateLimitPolicy PASSWORD_CONFIRM =
            closed("password.confirm", 5, Duration.ofMinutes(15));
    public static final RateLimitPolicy MFA_VERIFY =
            closed("mfa.verify", 5, Duration.ofMinutes(10));
    /**
     * Passwordless passkey sign-in ({@code POST /auth/webauthn/login/options} and {@code /login}), per address and
     * device together.
     *
     * <p>Both routes are anonymous and the first writes a ceremony row, so neither may be unmetered. Ten per ten
     * minutes covers a login page that starts a conditional-UI request on every load, a retry after a cancelled
     * sheet, and the completion itself, several times over. Separate from the login buckets so a household
     * signing in with passkeys does not spend the password budget, and the reverse.
     */
    public static final RateLimitPolicy PASSKEY_SIGN_IN =
            closed("passkey.signin", 10, Duration.ofMinutes(10));
    /**
     * The per-address backstop for {@link #PASSKEY_SIGN_IN}. The device id is client-supplied, so rotating it would
     * otherwise mint a fresh bucket per request; this bounds one address whatever it claims to be. Higher than the
     * per-device budget because a carrier NAT or an office shares one address.
     */
    public static final RateLimitPolicy PASSKEY_SIGN_IN_PER_IP =
            closed("passkey.signin.ip", 60, Duration.ofMinutes(10));
    public static final RateLimitPolicy OTP_SEND =
            closed("otp.send", 5, Duration.ofHours(1));
    public static final RateLimitPolicy OTP_VERIFY =
            closed("otp.verify", 5, Duration.ofMinutes(10));
    /**
     * Texts to one number, whatever the purpose.
     *
     * <p>Tighter than {@link #OTP_SEND} and keyed on the destination as well as the caller, because every text is
     * billed and a sign-in form that will text any number is the standard instrument of SMS-pumping fraud. The
     * per-destination bucket also stops the form being used to harass one number from many accounts or addresses.
     */
    public static final RateLimitPolicy SMS_SEND_PER_NUMBER =
            closed("sms.number", 3, Duration.ofHours(1));
    public static final RateLimitPolicy SMS_SEND_PER_IP =
            closed("sms.ip", 10, Duration.ofHours(1));
    public static final RateLimitPolicy HANDLE_AVAILABILITY =
            closed("handle.available", 30, Duration.ofHours(1));
    /**
     * Attempts to change one's handle, successful or not. The cooldown only starts after a success, so without this a
     * failed attempt — reserved, taken, invalid — would be free, and the change route would be an unmetered way to
     * probe which handles exist. Closed, like the availability check it parallels.
     */
    public static final RateLimitPolicy HANDLE_CHANGE =
            closed("handle.change", 10, Duration.ofHours(1));
    public static final RateLimitPolicy CONTACT_DISCOVERY =
            closed("contact.discovery", 1_000, Duration.ofDays(1));

    public static final RateLimitPolicy POST_CREATE =
            open("post.create", 30, Duration.ofHours(1));
    public static final RateLimitPolicy COMMENT_CREATE =
            open("comment.create", 60, Duration.ofHours(1));
    public static final RateLimitPolicy REACTION_WRITE =
            open("reaction.write", 300, Duration.ofHours(1));
    public static final RateLimitPolicy FOLLOW_WRITE_DAILY =
            open("follow.daily", 150, Duration.ofDays(1));
    public static final RateLimitPolicy FOLLOW_WRITE_HOURLY =
            open("follow.hourly", 20, Duration.ofHours(1));
    public static final RateLimitPolicy FRIEND_REQUEST =
            open("friend-request", 50, Duration.ofDays(1));
    public static final RateLimitPolicy MESSAGE_SEND =
            open("message.send", 600, Duration.ofHours(1));
    /**
     * Searching one's own messages. A full-text query over every conversation the caller is in is the most
     * expensive read in messaging, and a client that searched on every keystroke would spend it fast — so the
     * budget assumes debounced, deliberate searches.
     */
    public static final RateLimitPolicy MESSAGE_SEARCH =
            open("message.search", 300, Duration.ofHours(1));
    /** Following hashtags. Unfollowing is never limited: taking something away must always work. */
    public static final RateLimitPolicy HASHTAG_FOLLOW =
            open("hashtag.follow", 200, Duration.ofDays(1));
    public static final RateLimitPolicy CONVERSATION_CREATE =
            open("conversation.create", 50, Duration.ofDays(1));
    public static final RateLimitPolicy UPLOAD_TICKET =
            open("upload.ticket", 100, Duration.ofDays(1));
    public static final RateLimitPolicy REPORT_CREATE =
            open("report.create", 30, Duration.ofDays(1));
    public static final RateLimitPolicy SEARCH =
            open("search", 1_000, Duration.ofDays(1));
    /**
     * GIF picker searches and trending pages, per account per hour ({@code GET /media/gifs/*}).
     *
     * <p>Separate from {@link #SEARCH} because every call spends the deployment's quota with a third-party
     * provider (Tenor or Giphy) under one server-side key, so one account paging a picker in a loop must not be
     * able to exhaust it for everybody. 300 an hour is a picker opened and scrolled many times over; imports are
     * bounded separately by {@link #UPLOAD_TICKET}, because an import creates an asset like an upload does.
     */
    public static final RateLimitPolicy GIF_SEARCH =
            open("gif.search", 300, Duration.ofHours(1));
    /**
     * "See translation", per account per hour ({@code POST /translations}).
     *
     * <p>Same shape as {@link #GIF_SEARCH} and for the same reason: every uncached call spends the deployment's quota
     * with one third-party translation provider under one server-side key. 300 an hour covers a reader with automatic
     * translation on scrolling a long feed (clients translate only what is on screen) several times over. Fails open
     * like the other product budgets — a limiter outage costs provider quota, which is bounded and visible, not
     * access to anybody's account.
     */
    public static final RateLimitPolicy TRANSLATION =
            open("translation", 300, Duration.ofHours(1));
    public static final RateLimitPolicy COMMUNITY_CREATE =
            open("community.create", 5, Duration.ofDays(1));
    /**
     * Page creation. Same shape and the same number as {@link #COMMUNITY_CREATE}, for the same reason.
     *
     * <p>Creating pages is how somebody manufactures a plausible commercial surface to message people from, and
     * the daily limit is what stops that being a bulk operation. A separate policy rather than sharing the
     * community bucket because the two are independent product actions and exhausting one must not block the
     * other — somebody setting up a community for their business should not then be unable to make its page.
     */
    public static final RateLimitPolicy PAGE_CREATE =
            open("page.create", 5, Duration.ofDays(1));
    /**
     * Event creation. Higher than a page or a community, because events are the one container people
     * legitimately make repeatedly — a venue posting a week of listings is normal.
     */
    public static final RateLimitPolicy EVENT_CREATE =
            open("event.create", 20, Duration.ofDays(1));
    /**
     * Event invitations, per inviter per day.
     *
     * <p>The tightest of the three, because an invitation is an unsolicited notification to somebody who has not
     * asked for it — which is exactly the shape of invitation spam. Counted per invitee rather than per call, so
     * one request naming 200 people spends 200 tokens.
     */
    public static final RateLimitPolicy EVENT_INVITE =
            open("event.invite", 200, Duration.ofDays(1));
    public static final RateLimitPolicy STORY_CREATE =
            open("story.create", 50, Duration.ofDays(1));
    /** Invite links minted, per account per day. Revoking is never limited. */
    public static final RateLimitPolicy INVITE_CREATE =
            open("invite.create", 20, Duration.ofDays(1));
    /**
     * Anonymous invite-link previews, per IP.
     *
     * <p>A token is 128 random bits, so this is not what stops guessing — it bounds how fast one address can turn
     * leaked links into inviter names.
     */
    public static final RateLimitPolicy INVITE_LOOKUP_PER_IP =
            open("invite.lookup.ip", 60, Duration.ofHours(1));
    public static final RateLimitPolicy DATA_EXPORT =
            closed("data.export", 1, Duration.ofDays(30));

    /**
     * Analytics batch ingestion. Per actor, and the one product path that fails <b>closed</b>.
     *
     * <p>600 batches an hour. A client flushes every 15 seconds or 50 events, whichever comes first, so
     * a single active device is around 240 an hour; the headroom covers several devices, a metered-network
     * client on its slower 60-second cadence, and a queue draining after an offline spell.
     *
     * <p>The fail mode is the interesting part. Every other product path here fails open, because the
     * thing a limiter protects is the system and the cost of being wrong is a user who cannot post. This
     * one inverts, for two reasons. First, what needs protecting is not a user's access to a feature but a
     * partitioned, high-volume table — and if Redis is unavailable, an open failure removes the only brake
     * on writes to it, turning a cache outage into a database incident. Second, the cost of being wrong in
     * the closed direction is a lost metric datapoint, and analytics is explicitly never worth degrading
     * the product for. The general rule ("product paths fail open") exists to protect paths a user
     * notices; this is the one path that by construction they must not.
     */
    public static final RateLimitPolicy ANALYTICS_INGEST =
            closed("analytics.ingest", 600, Duration.ofHours(1));

    /** Read budgets — the anti-scraping controls. Fail open. */
    public static final RateLimitPolicy READ_BUDGET_PROFILES =
            open("read.profiles", 5_000, Duration.ofDays(1));
    public static final RateLimitPolicy READ_BUDGET_GRAPH_LISTS =
            open("read.graph-lists", 2_000, Duration.ofDays(1));
    public static final RateLimitPolicy READ_BUDGET_POST_LISTS =
            open("read.post-lists", 10_000, Duration.ofDays(1));
    /**
     * Comment thread pages. Separate from post lists because a thread read is a different cost — the
     * {@code RELEVANT} order ranks up to six hundred roots per page — and a reader working through one long thread
     * should not spend the budget their feed runs on.
     */
    public static final RateLimitPolicy READ_BUDGET_COMMENT_THREADS =
            open("read.comment-threads", 10_000, Duration.ofDays(1));
}
