package com.nexora.platform.security;

import com.nexora.platform.error.ErrorCode;

/**
 * An attribute-based authorization predicate over a specific target object.
 *
 * <p>RBAC answers "may this role do this kind of thing". A guard answers "may this actor do it to
 * <b>this</b> object". Holding {@code posts:post:update:own} does not let you edit <i>a</i> post;
 * {@code IsPostAuthor} decides <i>which</i> post ({@code adr/0007}).
 *
 * <h2>Contract</h2>
 * <ol>
 *   <li><b>Pure.</b> A guard reads state and returns a decision. It never mutates, never publishes an
 *       event, never sends a notification. {@code GuardPurityArchTest} enforces this, and it is what
 *       makes guards safe to compose and trivial to unit test.</li>
 *   <li><b>Resolves its own state.</b> Everything a guard needs comes from the database or from
 *       {@link GuardContext}. It never reads a request body field — a client-supplied value is a
 *       lookup key, never an authorization input.</li>
 *   <li><b>Privacy-shaped denial.</b> Return {@link Decision#denyNotFound} when the mere existence of
 *       the target is private. {@code ProblemMapper} turns that into a {@code 404} with the resource's
 *       not-found code, so a probe cannot distinguish "exists but hidden" from "absent".</li>
 *   <li><b>Composes with AND.</b> {@code @RequiresGuard({A.class, B.class})} requires both. There is
 *       no OR — an alternative must be expressed inside one named, tested guard, which forces the
 *       condition to be explicit rather than buried in annotation soup.</li>
 * </ol>
 *
 * @param <T> the target type this guard evaluates
 */
public interface Guard<T> {

    /**
     * @param actor   the authenticated caller, or {@link NexoraPrincipal#anonymous()}
     * @param target  the resolved target object, or {@code null} when the target could not be loaded
     * @param context request-scoped inputs: path variables, headers, the clock
     */
    Decision evaluate(NexoraPrincipal actor, T target, GuardContext context);

    /** Stable name used in logs, audit events and {@code GuardDeclarationMatchesDocsTest}. */
    default String guardName() {
        return getClass().getSimpleName();
    }

    /**
     * Resolves the target from path variables.
     *
     * <p>Override in any guard used at the endpoint level via {@link RequiresGuard}: the interceptor
     * has no way to know that {@code {postId}} means a {@code PostEntity}, so the guard performs its
     * own lookup. Guards with no object target (rate limits, account state, app version) leave this
     * as {@code null}.
     *
     * <p>Returning {@code null} for a target that <i>should</i> exist is normal and correct — the guard
     * then denies with the resource's not-found code, which is exactly the response an absent resource
     * would produce.
     */
    default T resolveTarget(GuardContext context) {
        return null;
    }

    /**
     * Endpoint-level entry point used by {@link AuthorizationInterceptor}.
     *
     * <p>Separated from {@link #evaluate} so that a service or another guard can still call
     * {@code evaluate} directly with an already-loaded target and avoid a second query.
     */
    default Decision evaluateFromContext(NexoraPrincipal actor, GuardContext context) {
        return evaluate(actor, resolveTarget(context), context);
    }

    /**
     * The outcome of a guard evaluation.
     *
     * <p>{@code reason} is for logs and metrics and is <b>never</b> returned to the client — telling a
     * caller "denied because blocked" is precisely the leak the 404-over-403 rule prevents.
     */
    record Decision(Outcome outcome, ErrorCode errorCode, String reason) {

        public enum Outcome {
            ALLOW,
            /** Not entitled, and existence is not secret. */
            DENY_FORBIDDEN,
            /** Not entitled, and existence is secret. Becomes a 404. */
            DENY_NOT_FOUND
        }

        private static final Decision ALLOW = new Decision(Outcome.ALLOW, null, null);

        public static Decision allow() {
            return ALLOW;
        }

        public static Decision denyForbidden(ErrorCode code, String reason) {
            return new Decision(Outcome.DENY_FORBIDDEN, code, reason);
        }

        public static Decision denyForbidden(String reason) {
            return denyForbidden(ErrorCode.FORBIDDEN, reason);
        }

        /**
         * @param code the <b>resource's</b> not-found code (e.g. {@code POST_NOT_FOUND}), so the
         *             response is indistinguishable from a genuinely absent resource
         */
        public static Decision denyNotFound(ErrorCode code, String reason) {
            return new Decision(Outcome.DENY_NOT_FOUND, code, reason);
        }

        public boolean isAllowed() {
            return outcome == Outcome.ALLOW;
        }

        public boolean isDenied() {
            return outcome != Outcome.ALLOW;
        }
    }
}
