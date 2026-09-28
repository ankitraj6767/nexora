package com.nexora.platform.persistence.routing;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.PrincipalLoader;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.core.Ordered;
import org.springframework.stereotype.Component;

import java.util.Optional;
import java.util.UUID;

/**
 * Runs every {@link PrincipalLoader#load} on the primary, so the principal cache is never filled from a replica.
 *
 * <h2>Why</h2>
 * The loader caches the principal (roles, permissions, state, trust level) in Redis for
 * {@code nexora.jwt.principal-cache-ttl}. Its cache fill is a read-only transaction on a request thread, which is
 * exactly what {@link ReadRoutingPolicy} sends to the replica — and the pin that gives read-your-writes is keyed on
 * the principal that <em>wrote</em>. A role revocation or a suspension is written by a staff member, not by the
 * affected account, so the affected account's next request is not pinned: it could read its pre-revocation roles
 * from a lagging replica and cache them for the whole TTL, well past the lag that produced them. That is the case
 * {@link DatabaseRouting#onPrimary} exists for.
 *
 * <h2>Why a wrapper here rather than a change inside the implementation</h2>
 * The implementation lives in {@code identity}; {@code platform} owns the filter chain, the realtime handshake and
 * every other call site through this one port. Wrapping the bean covers all of them — the HTTP filter, the realtime
 * gateway, the security module — and it wraps <em>outside</em> the implementation's {@code @Transactional} proxy,
 * so the forced flag is set before the transaction takes its first connection. (The routing data source sits behind
 * a {@code LazyConnectionDataSourceProxy}, so a wrap inside the method body would also work today; this does not
 * depend on that.)
 *
 * <p>{@link DatabaseRouting#onPrimary} is a thread-local flag and a no-op when no replica is configured, so this
 * costs nothing on a single-pool deployment. {@link PrincipalLoader#invalidate} touches only Redis and passes through.
 *
 * <p>Only beans declared as {@link PrincipalLoader} are wrapped; nothing injects the implementation by its concrete
 * class, and {@code PrincipalLoaderPrimaryPinningTest} holds that the wrapper still answers to the interface.
 */
@Component
public class PrincipalLoaderPrimaryPinning implements BeanPostProcessor, Ordered {

    @Override
    public Object postProcessAfterInitialization(Object bean, String beanName) {
        if (bean instanceof PrincipalLoader loader && !(bean instanceof PrimaryPinnedPrincipalLoader)) {
            return new PrimaryPinnedPrincipalLoader(loader);
        }
        return bean;
    }

    /**
     * Last among the {@link Ordered} post-processors, which is where the AOP auto-proxy creator also sits (at
     * highest precedence), so the wrapper is applied to the transactional proxy rather than the proxy to the
     * wrapper. Deliberately not {@code PriorityOrdered}: that group runs before the auto-proxy creator, which would
     * then see a wrapper with no {@code @Transactional} on it and the implementation's transaction would be lost.
     */
    @Override
    public int getOrder() {
        return Ordered.LOWEST_PRECEDENCE;
    }

    /** The wrapper. Public so a test can assert what the container hands out. */
    public static final class PrimaryPinnedPrincipalLoader implements PrincipalLoader {

        private final PrincipalLoader delegate;

        public PrimaryPinnedPrincipalLoader(PrincipalLoader delegate) {
            this.delegate = delegate;
        }

        @Override
        public Optional<NexoraPrincipal> load(UUID userId, UUID sessionId) {
            return DatabaseRouting.onPrimary(() -> delegate.load(userId, sessionId));
        }

        @Override
        public void invalidate(UUID userId) {
            delegate.invalidate(userId);
        }

        /** The wrapped loader, for diagnostics. */
        public PrincipalLoader delegate() {
            return delegate;
        }
    }
}
