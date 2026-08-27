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
     * Marks the action as auditable.
     *
     * <p><b>Not yet enforced.</b> The intended contract is that an audit event is written in the same
     * transaction, and that a failure to write one rolls the transaction back with
     * {@code AUDIT_WRITE_FAILED} — there is deliberately no best-effort audit path. Today this flag is
     * <em>declaration only</em>: the {@code security_audit_event} table exists and refuses mutation, but
     * nothing writes to it, and {@link AuthorizationInterceptor} does not check that anything did.
     *
     * <p>It is set on the handlers that will need it, so that turning enforcement on becomes a change in
     * one place rather than an audit of every controller. Until then, do not read a {@code true} here as
     * evidence that an action is audited. Tracked in {@code TODO.md}.
     */
    boolean audited() default false;

    enum Mode {
        /** Every listed permission is required. */
        ALL,
        /** Any one of the listed permissions suffices. */
        ANY
    }
}
