package com.nexora.platform.security;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * Declares the RBAC permission a handler requires.
 *
 * <p>Every {@code @RestController} method must carry either this, {@link RequiresGuard}, or
 * {@link PermitAnonymous}. A method with none of them <b>fails application startup</b> — see
 * {@link EndpointAuthorizationCoverage}. Deny-by-default is enforced by the process refusing to boot,
 * not by a code review someone might skip.
 *
 * <p>This is only the first half of an authorization decision. Anything touching a specific object
 * also needs {@link RequiresGuard} — see {@link Guard} for why.
 *
 * <pre>{@code
 * @PatchMapping("/{postId}")
 * @RequiresPermission(Permission.POSTS_POST_UPDATE_OWN)
 * @RequiresGuard({ IsPostAuthor.class, WithinEditWindow.class })
 * PostResponse update(@PathVariable UUID postId, @Valid @RequestBody UpdatePostRequest request) { … }
 * }</pre>
 */
@Target({ElementType.METHOD, ElementType.TYPE})
@Retention(RetentionPolicy.RUNTIME)
@Documented
public @interface RequiresPermission {

    /**
     * One or more permission strings. When several are given, {@link #mode()} decides whether all or
     * any are required.
     */
    String[] value();

    Mode mode() default Mode.ALL;

    /**
     * Requires a factor to have been re-asserted recently.
     *
     * <p>Set for credential changes, case-bound PII reads, role grants, kill switches and secret
     * rotation. Zero means no step-up requirement.
     */
    int stepUpMinutes() default 0;

    /**
     * Requires a non-empty {@code X-Nexora-Justification} header of at least 20 characters.
     *
     * <p>Set for every privileged staff action. A justification that is a copy-paste of the actor's
     * last five is rejected, because "investigating" repeated forever is not a justification.
     */
    boolean requiresJustification() default false;

    /**
     * Marks the action as auditable, and guarantees a row.
     *
     * <p>Enforced by {@link com.nexora.platform.security.audit.AuditEnforcementInterceptor}: a request to a route
     * carrying this flag cannot succeed without leaving a {@code security_audit_event} row. If the handler writes
     * one itself, nothing else happens. If it does not, a fallback access row is written and the omission is
     * counted under {@code nexora_audit_enforcement_total{outcome="written-by-fallback"}} and logged with the
     * handler's name.
     *
     * <p>Be precise about the two strengths this offers, because they are not the same:
     *
     * <ul>
     *   <li>A handler that writes through {@code AdminAuditTrail} gets the <b>same-transaction</b> guarantee. Those
     *       methods run {@code Propagation.MANDATORY} and throw {@code AUDIT_WRITE_FAILED}, so an action whose
     *       audit row cannot be written does not take effect. That is the strong contract, and it is the one to
     *       aim for on anything that changes state.</li>
     *   <li>A handler that writes nothing gets the <b>backstop</b>: a row recorded after the response, describing
     *       the access but not what changed. Complete for a read; a placeholder for a write. An interceptor runs
     *       outside the handler's transaction, so it cannot offer more than this.</li>
     * </ul>
     *
     * <p>This flag previously carried a note saying it was declaration only and that a {@code true} here was not
     * evidence an action was audited. That is no longer the case, but the weaker of the two guarantees above is
     * still weaker — so on a state-changing route, prefer a purpose-built write.
     */
    boolean audited() default false;

    enum Mode {
        /** Every listed permission is required. */
        ALL,
        /** Any one of the listed permissions suffices. */
        ANY
    }
}
