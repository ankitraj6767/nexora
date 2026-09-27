package com.nexora.platform.security;

import java.util.Optional;
import java.util.UUID;

/**
 * Where {@code PrincipalLoader} gets an account's computed trust level from.
 *
 * <p>Implemented by the {@code security} module, which owns the risk score and the staff override
 * ({@code security_account_risk}, {@code security_trust_override}). Declared in {@code platform} rather than in
 * {@code security.api} because the consumer is {@code identity.PrincipalLoaderImpl}, and {@code identity} sits at
 * the root of the module graph with no dependencies at all — importing {@code security} would put it downstream
 * of moderation, posts and everything else {@code security} reaches.
 *
 * <h2>Fail-safe contract</h2>
 * {@link Optional#empty()} means "no assessment is available" — no row yet, or the store could not be read. The
 * loader then falls back to its state-derived default ({@code ACTIVE → T1}, otherwise {@code T0}), which is the
 * behaviour the platform had before scoring existed. An implementation must return empty rather than throw, because
 * this runs on every principal cache miss and an exception here would turn a risk-store outage into an
 * authentication outage.
 *
 * <p>The source is never consulted for an account that is not {@code ACTIVE}: an unverified, suspended or
 * deactivated account is {@code T0} whatever its score, so a staff override cannot lift a suspended account into a
 * trusted budget.
 */
public interface TrustLevelSource {

    Optional<NexoraPrincipal.TrustLevel> trustLevelFor(UUID userId);
}
