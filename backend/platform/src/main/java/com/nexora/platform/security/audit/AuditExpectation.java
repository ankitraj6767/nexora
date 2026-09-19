package com.nexora.platform.security.audit;

/**
 * Tracks, for the duration of one request, whether an audit row was owed and whether one was written.
 *
 * <h2>Why this exists</h2>
 * {@code @RequiresPermission(audited = true)} was <b>declaration only</b> for as long as it existed. Its own
 * javadoc said so, and said the intended contract was that a failure to write an audit row rolls the transaction
 * back. Nothing wrote a row for most of the ~40 routes carrying the flag, and nothing checked that anything had.
 * So a {@code true} there was not evidence an action was audited — it was evidence somebody intended it to be.
 *
 * <p>That is worse than an unaudited route, because the flag reads as a control to everybody reviewing the
 * controller. {@link AuditEnforcementInterceptor} turns it into one.
 *
 * <h2>A ThreadLocal, and why that is the right shape here</h2>
 * The writer and the verifier cannot pass a value between them. {@code AuditWriter} is called from deep inside a
 * service — sometimes several frames down, sometimes not at all — and the interceptor that has to know whether it
 * ran sits outside the handler entirely. Threading a token through every service signature to carry
 * "an audit row was written" would put an infrastructure concern into every domain method's parameters.
 *
 * <p>The same reasoning {@code RequestContext} already rests on, and the same hazard: a {@link ThreadLocal} that
 * is not cleared leaks into the next request on a pooled thread. Here the leak is specifically dangerous — a
 * stale {@code satisfied} would make the next audited request appear to have written a row it did not. So
 * {@link #clear()} is called from {@code afterCompletion}, which Spring runs even when the handler threw.
 *
 * <p>Not {@code InheritableThreadLocal}. An audit row written on a different thread — a worker, an
 * {@code @Async} call — is not part of this request's transaction and must not satisfy its expectation.
 */
public final class AuditExpectation {

    /**
     * Null when nothing is expected, which is the overwhelmingly common case.
     *
     * <p>Nothing is allocated for an unaudited route. That matters because this is consulted on every request to
     * every endpoint.
     */
    private static final ThreadLocal<State> CURRENT = new ThreadLocal<>();

    private AuditExpectation() {
    }

    /**
     * Declares that this request owes an audit row.
     *
     * @param action the action name to record if the handler writes nothing itself. Derived from the route
     *               rather than invented, so a fallback row is still attributable to a specific endpoint
     */
    public static void expect(String action) {
        CURRENT.set(new State(action));
    }

    /**
     * Marks the expectation met. Called by whatever writes {@code security_audit_event}.
     *
     * <p>Safe to call when nothing is expected, and deliberately so: most audit writes happen on routes that do
     * not carry the flag — a moderation decision writes a rich row regardless — and making the writer check
     * first would put this class's state machine into the writer.
     */
    public static void satisfy() {
        State state = CURRENT.get();
        if (state != null) {
            state.satisfied = true;
        }
    }

    /** Whether this request owes a row. */
    public static boolean isExpected() {
        return CURRENT.get() != null;
    }

    /** Whether a row was written. False when nothing was expected. */
    public static boolean isSatisfied() {
        State state = CURRENT.get();
        return state != null && state.satisfied;
    }

    /** The action name to use for a fallback row, or null when nothing is expected. */
    public static String expectedAction() {
        State state = CURRENT.get();
        return state == null ? null : state.action;
    }

    /**
     * Drops the expectation.
     *
     * <p>Must be called on every path out of a request, including the exceptional one. {@code remove()} rather
     * than {@code set(null)}, so the entry leaves the thread's map instead of being retained as a null value on
     * a pool of threads that will outlive every request.
     */
    public static void clear() {
        CURRENT.remove();
    }

    private static final class State {

        private final String action;
        private boolean satisfied;

        private State(String action) {
            this.action = action;
        }
    }
}
