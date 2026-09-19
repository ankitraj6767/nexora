package com.nexora.platform.security.audit;

import com.nexora.platform.security.NexoraPrincipal;

/**
 * The narrow write {@link AuditEnforcementInterceptor} needs when a handler owed an audit row and wrote none.
 *
 * <h2>Why a port in {@code platform} rather than a call into {@code security}</h2>
 * {@code platform} depends on no module, and the rule in {@code MODULE_BOUNDARIES.md} §4 is that a port
 * implemented by many modules belongs in {@code platform} while a port implemented by one may live in the
 * consumer's {@code api}. This one has a single implementer — {@code security.domain.AuditWriter} — so by that
 * rule it could sit in an {@code api} package. It does not, for a reason the rule does not cover: the
 * <em>consumer</em> is {@code platform} itself, and there is no {@code platform.api} to put it in. An interface
 * here creates no edge in either direction.
 *
 * <h2>Deliberately not the full audit surface</h2>
 * One method, taking a value object, recording an access. It cannot write a role change, an enforcement action or
 * a state transition, and that is the point: those have purpose-built methods on
 * {@code AdminAuditTrail} whose parameters force the caller to supply before and after states. A general
 * "write me an audit row" port reachable from an interceptor would become the easy path, and the audit trail
 * would fill with rows that record that something happened without recording what changed.
 *
 * <p>What this records is strictly an <b>access</b>: an actor reached an endpoint that is declared auditable and
 * the request succeeded. For a read — a contact lookup, an audit search — that is the entire event and the row is
 * complete. For a write it is a weaker record than the handler should have produced itself, which is why the
 * interceptor counts every use separately and logs the handler's name.
 */
public interface AuditTrailPort {

    /**
     * Records that an audited endpoint was reached successfully.
     *
     * <p>Must not throw. It is called from {@code afterCompletion}, by which point the handler's transaction has
     * already committed — so there is nothing left to roll back and an exception here would replace a successful
     * response with a failure the client cannot act on. Implementations log and swallow; the interceptor counts
     * the attempt either way so a silently failing audit path is still visible as a gap between attempts and
     * rows.
     */
    void recordAuditedAccess(AccessRecord record);

    /**
     * One audited access.
     *
     * @param actor      who made the request
     * @param action     a stable action name derived from the route, e.g. {@code admin.user.read}
     * @param route      the matched route template, for the {@code target_type}-less case
     * @param httpMethod the request method, so a read and a write are distinguishable in the trail
     * @param statusCode the response status. Only successful requests are recorded — a refused one is already
     *                   counted by the authorization metrics and writing an audit row for every {@code 403}
     *                   would let an unauthenticated scan fill the one table nobody may delete from
     * @param justification the {@code X-Nexora-Justification} header, or null. Passed in rather than read from
     *                   {@code RequestContext} by the implementation, so the writer stays callable without a
     *                   servlet request — the same rule {@code LayerArchTest.domainIsTransportAgnostic} enforces
     *                   on every other domain class, and the reason {@code ConsentLedgerStore.append} takes a
     *                   request id as a parameter instead of reaching for one
     */
    record AccessRecord(
            NexoraPrincipal actor,
            String action,
            String route,
            String httpMethod,
            int statusCode,
            String justification
    ) {
    }
}
