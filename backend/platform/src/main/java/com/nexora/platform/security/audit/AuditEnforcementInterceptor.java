package com.nexora.platform.security.audit;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.RequiresPermission;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.lang.NonNull;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Component;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;

import java.util.Locale;

/**
 * Makes {@code @RequiresPermission(audited = true)} mean something.
 *
 * <h2>What was wrong</h2>
 * The flag was set on roughly forty routes and read by nothing. {@code RequiresPermission}'s own javadoc admitted
 * it — "do not read a {@code true} here as evidence that an action is audited" — which is an unusual thing for a
 * security annotation to have to say about itself, and is the shape of defect this repository keeps recording: a
 * control that is declared, documented, reviewed, and inert.
 *
 * <p>Nine of those routes had a purpose-built write through {@code AdminAuditTrail}. The rest — every contact
 * read, every audit search, every flag rollout, every block, every account deactivation, every media delete —
 * wrote nothing at all. {@code security_audit_event} was append-only, hash-chained, partitioned, verified daily,
 * and largely empty.
 *
 * <h2>What this can and cannot guarantee, stated precisely</h2>
 * The javadoc's stated contract was that an audit row is written <b>in the same transaction</b> and that failing
 * to write one rolls that transaction back. This interceptor <b>does not achieve that</b>, and it would be
 * dishonest to describe it as if it did:
 *
 * <ul>
 *   <li>A {@code HandlerInterceptor} runs outside the handler's transaction. {@code @Transactional} sits on the
 *       service the controller calls, so by {@code afterCompletion} the commit has already happened. There is
 *       nothing left to roll back.</li>
 *   <li>So the same-transaction guarantee is only available to a <em>handler that writes its own row</em>, which
 *       is what the purpose-built {@code AdminAuditTrail} methods do — they run with
 *       {@code Propagation.MANDATORY} and a failure there genuinely does fail the action.</li>
 * </ul>
 *
 * <p>What this adds is the weaker property that actually closes the gap: <b>an audited route can no longer
 * succeed without leaving a row.</b> If the handler wrote one, nothing happens here. If it did not, a fallback
 * access row is written after the fact and the omission is counted and logged by handler name, so the route can be
 * given a proper write. The trail stops being silently empty, and the distance between "recorded properly" and
 * "recorded by the backstop" is a metric rather than a guess.
 *
 * <h2>Only successful requests</h2>
 * A refused request writes nothing. Authorization refusals are already counted by
 * {@code nexora_authz_decisions_total}, and writing a row per {@code 401} would let an unauthenticated scan of an
 * admin path fill the one table in the system that nobody — including {@code SUPER_ADMIN} — is permitted to delete
 * from. A {@code 5xx} is also skipped: the handler may have rolled back, and an audit row asserting an action took
 * place when it did not is worse than no row.
 *
 * <h2>Position in the chain</h2>
 * Registered immediately after {@code AuthorizationInterceptor}, which is load-bearing in both directions.
 * {@link #preHandle} must run after the principal is resolved and after the request has survived every
 * authorization check, so that an expectation is never registered for a request that is about to be refused.
 * {@link #afterCompletion} then runs <em>before</em> authorization's, because Spring unwinds interceptors in
 * reverse — which is fine, as nothing here depends on that ordering, but it is why {@link AuditExpectation#clear()}
 * lives here rather than being left to a later interceptor to tidy up.
 */
@Component
public class AuditEnforcementInterceptor implements HandlerInterceptor {

    private static final Logger log = LoggerFactory.getLogger(AuditEnforcementInterceptor.class);

    /**
     * The audit trail, when a module supplies one.
     *
     * <p>{@link ObjectProvider} because {@code platform} must build and boot without {@code security}: its own
     * test slices have no {@code AuditWriter}, and a hard dependency would make this class unconstructable there.
     * When absent, an unwritten expectation is logged and counted rather than silently ignored — a deployment
     * running audited routes with no audit implementation is a real misconfiguration and should be visible.
     */
    private final ObjectProvider<AuditTrailPort> auditTrail;
    private final ObjectProvider<MeterRegistry> meters;

    public AuditEnforcementInterceptor(ObjectProvider<AuditTrailPort> auditTrail,
                                       ObjectProvider<MeterRegistry> meters) {
        this.auditTrail = auditTrail;
        this.meters = meters;
    }

    @Override
    public boolean preHandle(@NonNull HttpServletRequest request,
                            @NonNull HttpServletResponse response,
                            @NonNull Object handler) {
        if (!(handler instanceof HandlerMethod handlerMethod)) {
            return true;
        }
        RequiresPermission declaration = AnnotatedElementUtils.findMergedAnnotation(
                handlerMethod.getMethod(), RequiresPermission.class);
        if (declaration == null) {
            declaration = AnnotatedElementUtils.findMergedAnnotation(
                    handlerMethod.getBeanType(), RequiresPermission.class);
        }
        if (declaration == null || !declaration.audited()) {
            // Not audited. Nothing is allocated and no ThreadLocal entry is created, which matters because this
            // runs on every request to every endpoint.
            return true;
        }
        AuditExpectation.expect(actionNameFor(declaration, handlerMethod));
        return true;
    }

    /**
     * Verifies the expectation, and always clears it.
     *
     * <p>The {@code finally} is the important part. {@code afterCompletion} is the only hook Spring guarantees to
     * run on the exceptional path, and a {@link ThreadLocal} left set would make the <em>next</em> request on this
     * pooled thread appear to have already written an audit row — turning a leak into a silent hole in the trail.
     */
    @Override
    public void afterCompletion(@NonNull HttpServletRequest request,
                               @NonNull HttpServletResponse response,
                               @NonNull Object handler,
                               @Nullable Exception ex) {
        try {
            if (!AuditExpectation.isExpected()) {
                return;
            }
            if (AuditExpectation.isSatisfied()) {
                count("written-by-handler");
                return;
            }
            if (ex != null || !isSuccess(response.getStatus())) {
                // The action did not take effect, or may not have. See the class javadoc on why a row is worse
                // than no row here.
                count("skipped-unsuccessful");
                return;
            }
            writeFallback(request, response, handler);
        } finally {
            AuditExpectation.clear();
        }
    }

    private void writeFallback(HttpServletRequest request, HttpServletResponse response, Object handler) {
        NexoraPrincipal principal = CurrentPrincipal.get();
        if (principal == null || principal.isAnonymous()) {
            // An audited route reached anonymously should be impossible: `audited` only ever appears alongside
            // `@RequiresPermission`, and the authorization interceptor refuses an anonymous caller before this
            // expectation is registered. Counted rather than asserted, because the useful response to
            // "impossible thing happened" is a metric somebody can alert on, not a 500 for the user.
            count("skipped-anonymous");
            log.warn("An audited route completed with no principal: {} {}",
                    request.getMethod(), routeOf(request));
            return;
        }

        AuditTrailPort trail = auditTrail.getIfAvailable();
        if (trail == null) {
            count("no-implementation");
            log.error("{} {} is declared audited and nothing recorded it: no AuditTrailPort bean is present. "
                      + "This deployment is running audited routes with no audit trail.",
                    request.getMethod(), routeOf(request));
            return;
        }

        String action = AuditExpectation.expectedAction();
        trail.recordAuditedAccess(new AuditTrailPort.AccessRecord(
                principal,
                action,
                routeOf(request),
                request.getMethod(),
                response.getStatus(),
                request.getHeader(com.nexora.platform.web.RequestContext.HEADER_JUSTIFICATION)));

        count("written-by-fallback");

        // Warn, with the handler named, because a route relying on the backstop is under-describing its own
        // action: the fallback row says "this endpoint was reached" and cannot say what changed. For a read that
        // is the whole event; for a write it is a placeholder until the handler writes its own. Naming the
        // handler is what makes the list of such routes obtainable from the logs rather than by re-reading every
        // controller.
        log.warn("{} {} is declared audited and wrote no audit row; recorded a fallback access row for "
                 + "action={}. Handler: {}",
                request.getMethod(), routeOf(request), action, describe(handler));
    }

    /**
     * A stable action name for a fallback row.
     *
     * <p>Derived from the declared permission rather than from the route, and that is a deliberate trade. A route
     * template contains path variables and changes when a URL is restructured, whereas a permission string like
     * {@code admin:user:contact:read:case} is the thing the action actually <em>is</em> — and it is already the
     * vocabulary {@code RBAC_MATRIX.md} and the authorization metrics use, so a reader correlating an audit row
     * with a permission denial does not have to translate.
     *
     * <p>Colons become dots to match the existing hand-written action names ({@code admin.role.granted},
     * {@code moderation.decision.created}), so the {@code action} column stays searchable with one convention
     * instead of two. Suffixed with {@code .accessed} so a backstop row is distinguishable from a purpose-built
     * one at a glance, which matters when reading the trail for what a route actually recorded.
     */
    private static String actionNameFor(RequiresPermission declaration, HandlerMethod handlerMethod) {
        String[] permissions = declaration.value();
        if (permissions.length == 0) {
            // No permission to derive from. Falls back to the handler, which is always present.
            return handlerMethod.getBeanType().getSimpleName().toLowerCase(Locale.ROOT)
                   + "." + handlerMethod.getMethod().getName().toLowerCase(Locale.ROOT) + ".accessed";
        }
        return permissions[0].replace(':', '.') + ".accessed";
    }

    /** 2xx and 3xx. A redirect is a successful outcome for the action that produced it. */
    private static boolean isSuccess(int status) {
        return status >= 200 && status < 400;
    }

    private static String routeOf(HttpServletRequest request) {
        Object template = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
        return template instanceof String pattern ? pattern : request.getRequestURI();
    }

    private static String describe(Object handler) {
        return handler instanceof HandlerMethod method
                ? method.getShortLogMessage()
                : String.valueOf(handler);
    }

    private void count(String outcome) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            // The tag set is a fixed six values, so this cannot blow up cardinality. The ratio between
            // `written-by-handler` and `written-by-fallback` is the number worth watching: it is the share of
            // audited actions that describe themselves properly.
            registry.counter("nexora_audit_enforcement_total", "outcome", outcome).increment();
        }
    }
}
