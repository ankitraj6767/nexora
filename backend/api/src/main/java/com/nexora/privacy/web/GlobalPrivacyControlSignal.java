package com.nexora.privacy.web;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.web.AuthenticatedRequestSignal;
import com.nexora.platform.web.RequestContext;
import com.nexora.privacy.domain.GpcWithdrawalRecorder;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.stereotype.Component;

/**
 * Reads the {@code Sec-GPC} header and hands the signal to the domain.
 *
 * <h2>Why this is a separate class from {@link GpcWithdrawalRecorder}</h2>
 * The first version was one class in {@code privacy.domain} that read the header and
 * {@link RequestContext} itself, and {@code LayerArchTest.domainIsTransportAgnostic} refused it. The rule is
 * right and the reason is concrete rather than aesthetic: a domain class that reaches for ambient request state
 * cannot be called from a worker, from the outbox drain, or from a test without a servlet container — and the
 * consent recorder is exactly the kind of thing a backfill will one day want to call.
 *
 * <p>So the split is along the only axis that matters: <b>this</b> class knows about HTTP and decides nothing,
 * and the recorder decides everything and knows nothing about HTTP.
 *
 * <h2>The parse is exact, deliberately</h2>
 * Only {@code "1"}. Global Privacy Control defines one truthy value and says nothing about others, so
 * {@code "0"}, {@code "true"}, {@code " 1"} and an empty header are all treated as no signal. A lenient parse
 * would turn {@code Sec-GPC: 0} — which a browser may send to mean the opposite — into a withdrawal, and a
 * withdrawal recorded in an append-only ledger cannot be corrected, only added to.
 *
 * <h2>Cost on the common path</h2>
 * One header lookup and a string comparison, and then it returns. That matters because
 * {@code PostAuthorizationSignalInterceptor} invokes this on every authenticated request to every route: the
 * region resolution and the two ledger reads are all behind the header check, so an account whose browser does
 * not send the header pays nothing for the feature.
 */
@Component
public class GlobalPrivacyControlSignal implements AuthenticatedRequestSignal {

    /** The header, as specified by Global Privacy Control. */
    static final String HEADER = "Sec-GPC";

    /** The only value that means anything. See the class javadoc on why this is not a truthiness check. */
    private static final String ENABLED = "1";

    private final GpcWithdrawalRecorder recorder;

    public GlobalPrivacyControlSignal(GpcWithdrawalRecorder recorder) {
        this.recorder = recorder;
    }

    @Override
    public void observe(HttpServletRequest request, NexoraPrincipal principal) {
        if (!ENABLED.equals(request.getHeader(HEADER))) {
            return;
        }
        // The correlation id is read here rather than inside the recorder, for the layering reason above. On this
        // path it is always present, because NexoraRequestContextFilter has already run.
        recorder.record(principal.userId(), RequestContext.requestId());
    }
}
