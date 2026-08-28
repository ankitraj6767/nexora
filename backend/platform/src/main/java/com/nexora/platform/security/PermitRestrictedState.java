package com.nexora.platform.security;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * Keeps a write reachable for an account state that cannot otherwise write.
 *
 * <p>{@link AuthorizationInterceptor} refuses every unsafe method when
 * {@link NexoraPrincipal.AccountState#canWrite()} is false. That is right for almost everything and wrong for a
 * small, important set of actions: the ones a restricted account must be able to take <em>because</em> it is
 * restricted.
 *
 * <p>Without this annotation those actions are unreachable, and the failure is silent in the worst way — the
 * route exists, the permission is granted, the documentation says the right is available, and the only thing
 * that reveals otherwise is a person in exactly the situation the right was written for. Two such rights already
 * exist in this system:
 *
 * <ul>
 *   <li><b>Cancelling a pending deletion.</b> Requesting deletion moves the account to
 *       {@code DELETION_PENDING}, which cannot write. The entire point of the thirty-day grace period is that it
 *       can be called off, and calling it off is a {@code DELETE}.</li>
 *   <li><b>Filing an appeal.</b> {@code SUSPENDED} keeps read access specifically so the appeal right is usable
 *       ({@code MODERATION_SYSTEM.md} §7 rung 8) — but filing an appeal is a {@code POST}. The read carve-out
 *       on its own gets somebody as far as reading the notice about a decision they cannot contest.</li>
 * </ul>
 *
 * <h2>This is a carve-out from state, and from nothing else</h2>
 * Permissions, guards, step-up and justification all still run. A handler carrying this is not less protected;
 * it is protected by the same checks with one specific gate — "this account may not write" — waived for the
 * states named, because for this handler that gate is the bug.
 *
 * <h2>{@link #because()} is required</h2>
 * Not documentation for its own sake. Every use of this annotation is a deliberate hole in a blanket rule, and
 * the reason it is safe is never obvious from the route name. Requiring the sentence means the next person to
 * read it can judge whether it is still true, rather than guessing why it is there and leaving it alone.
 *
 * <pre>{@code
 * @DeleteMapping("/deletion")
 * @RequiresPermission(Permission.USERS_ACCOUNT_DELETE_OWN)
 * @PermitRestrictedState(value = AccountState.DELETION_PENDING,
 *         because = "Cancelling is the point of the grace period, and the state it cancels blocks writes.")
 * void cancelDeletion() { … }
 * }</pre>
 */
@Target({ElementType.METHOD, ElementType.TYPE})
@Retention(RetentionPolicy.RUNTIME)
@Documented
public @interface PermitRestrictedState {

    /**
     * The states allowed to reach this handler despite being unable to write.
     *
     * <p>Listed explicitly rather than "any non-writable state". A handler that needs to be reachable while a
     * deletion is pending has not necessarily been thought about for a suspended account, and enumerating
     * forces that question to be answered once rather than assumed forever.
     *
     * <p>{@code BANNED} and {@code DELETED} cannot be named usefully: they fail
     * {@link NexoraPrincipal.AccountState#canAuthenticate()}, which is checked first and is not waivable here.
     */
    NexoraPrincipal.AccountState[] value();

    /** Why this handler must stay reachable. Read by humans; see the class comment. */
    String because();
}
