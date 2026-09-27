package com.nexora.platform.security.signal;

/**
 * The closed vocabulary of anti-abuse signals ({@code brief §36}).
 *
 * <p>An enum in {@code platform} rather than in the {@code security} module because the producers are spread across
 * modules that {@code security} itself depends on — {@code posts}, {@code messaging}, {@code socialgraph} and the
 * platform rate limiter all emit, and none of them may import {@code security} without closing a cycle
 * ({@code security → moderation → posts}). The sink interface and its vocabulary therefore live in the shared
 * substrate, exactly as {@code AuditTrailPort} does, and {@code security} implements the sink.
 *
 * <p>Every constant is <b>stored by name</b> in {@code security_signal.signal_type}, so renaming one is a data
 * migration. Adding one is free, and an unknown name read back from the table (written by a newer release during a
 * rolling deploy) is skipped by the scorer rather than failing it — see {@code RiskScorer}.
 *
 * <p>Each type says what it is evidence <em>of</em>. Several are evidence that an account is under attack rather
 * than that it is an attacker ({@link #LOGIN_FAILURE_BURST}), and the default weights in {@code nexora.risk}
 * reflect that: a signal that the owner cannot cause must never be able to restrict the owner on its own.
 */
public enum SignalType {

    /** Several accounts created from one /24 (or /48) inside the clustering window. Registration clustering. */
    REGISTRATION_CLUSTER,

    /** Several accounts created from one device id or client fingerprint inside the window. */
    SIGNUP_VELOCITY_DEVICE,

    /**
     * Repeated password failures against one account. Evidence the account is being <em>targeted</em>; weighted low
     * and fed to device verification rather than to reach.
     */
    LOGIN_FAILURE_BURST,

    /** One address failing against many distinct accounts: the shape of a credential-stuffing run. Subject is the IP. */
    CREDENTIAL_STUFFING,

    /** A successful sign-in from an address that was credential-stuffing at the time. The takeover signal. */
    SUSPICIOUS_LOGIN,

    /** A refusal by the platform rate limiter. Aggregated per bucket per hour, never one row per refusal. */
    RATE_LIMIT_VIOLATION,

    /** Follow/unfollow cycling against the same account, or a follow refused by the churn guard. */
    FOLLOW_CHURN,

    /** The same body (SimHash) posted or messaged by this account across many recipients or alongside many others. */
    DUPLICATE_CONTENT,

    /** A write carried a link to a domain on the SUSPICIOUS list. Allowed, recorded. */
    SUSPICIOUS_LINK,

    /** A write was refused because it carried a link to a BLOCKED domain. */
    BLOCKED_LINK,

    /** A credential or contact change on the account (password reset, email change, new device). Score 0; context. */
    ACCOUNT_SECURITY_CHANGE,

    /** New device + password reset/change + contact change inside the takeover window. */
    ATO_SEQUENCE,

    /** A moderation decision against the account's content or conduct took effect. Recorded for the review surface. */
    REPORT_UPHELD
}
