package com.nexora.security.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Erases sign-in history and trust overrides — and keeps the audit log.
 *
 * <h2>Sign-in history goes</h2>
 * {@code security_login_event} is a list of IP addresses, approximate cities, devices and times. It exists so a
 * person can see where their account has been signed in from, which is a purpose that ends with the account. It is
 * also, in aggregate, a movement history, and it has no fraud value once there is no account to protect.
 *
 * <h2>The audit log stays, and cannot be otherwise</h2>
 * {@code security_audit_event} is append-only and hash-chained: each row carries a hash covering the previous one,
 * so a row cannot be removed without breaking the chain from that point to the present. Deleting one would not just
 * lose a record — it would make the whole chain unverifiable, which is the property the chain exists to provide.
 * The table's own triggers refuse {@code UPDATE} and {@code DELETE}.
 *
 * <p>The rows that name this account are almost entirely staff actions taken <em>on</em> it: a role grant, a
 * case-bound PII read, an enforcement. They are the accountability record for those staff members, not a record of
 * the person's own activity, and destroying them on request would mean anybody could erase the evidence of what was
 * done to them by asking for their account to be deleted.
 *
 * <p>What makes this tolerable is that the audit row holds ids, not content, and once {@code identity} has run the
 * id resolves to nothing outside the tombstone. Retained for seven years, named in the completion record, and
 * stated plainly rather than glossed.
 */
@Component
public class SecurityAccountErasure implements AccountErasure {

    /**
     * How long audit rows naming the account are kept.
     *
     * <p>Seven years, matching the retention the audit table was built for. As with the other stated retentions
     * here, no sweep enforces it yet — and in this case a sweep is not simply unwritten but structurally awkward,
     * because deleting from a hash-chained table requires re-chaining or a tombstone scheme of its own. Recorded in
     * {@code TODO.md} rather than implied to be handled.
     */
    private static final int AUDIT_RETENTION_YEARS = 7;

    private final TableEraser eraser;
    private final Clock clock;

    public SecurityAccountErasure(TableEraser eraser, Clock clock) {
        this.eraser = eraser;
        this.clock = clock;
    }

    @Override
    public String participantName() {
        return "security";
    }

    @Override
    public int order() {
        // With credentials rather than settings: sign-in history is part of closing the door, and erasing it in the
        // same band as the sessions it describes keeps the two from drifting apart if one fails.
        return ORDER_CREDENTIALS;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of(
                "security_login_event",
                "security_trust_override",
                "security_sensitive_account",
                "security_account_risk",
                "security_signal",
                "security_link_reputation",
                "security_approval",
                "security_audit_event");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;
        removed += eraser.eraseBy("security_login_event", "user_id", userId);
        removed += eraser.eraseBy("security_trust_override", "user_id", userId);
        removed += eraser.eraseBy("security_sensitive_account", "user_id", userId);
        // The computed score is derived data about the person and goes with them.
        removed += eraser.eraseBy("security_account_risk", "user_id", userId);
        // Signals are unlinked, not deleted: the security_signal table comment (V1008) keeps them as pseudonymous
        // abuse evidence for the rest of their 180-day retention, so a cluster of fake accounts stays visible as a
        // cluster after its members are deleted.
        removed += eraser.nullifyBy("security_signal", "subject_id", userId);
        // security_signal.triaged_by, security_link_reputation.created_by and security_approval's requester/approver
        // are staff attribution, kept for the same reason the audit log is: they record what staff did.

        long auditRows = eraser.countBy("security_audit_event", "target_id", userId);
        if (auditRows == 0) {
            return Result.of(removed);
        }

        return Result.of(removed, List.of(new Retention(
                "Audit records of staff actions on your account (%d)".formatted(auditRows),
                "These record what our staff did and why. The log cannot be altered or deleted by design, "
                        + "which is what makes it worth having. It holds identifiers rather than any of your "
                        + "content.",
                clock.instant().plus(AUDIT_RETENTION_YEARS * 365L, ChronoUnit.DAYS))));
    }
}
