package com.nexora.platform.security;

import java.util.Collection;
import java.util.Map;
import java.util.UUID;

/**
 * Batched read of computed account risk, for ranking and triage.
 *
 * <p>Implemented by the {@code security} module over {@code security_account_risk}. In {@code platform} for the same
 * reason as {@link TrustLevelSource}: the two consumers are {@code feed} (the spam penalty) and {@code moderation}
 * (the triage scorer), and {@code moderation} is upstream of {@code security}, so it cannot import it.
 *
 * <h2>Contract</h2>
 * <ul>
 *   <li>One query for the whole collection. The feed calls this once per page for every candidate author.</li>
 *   <li>Values are normalised to {@code 0..1} ({@code score / 100}). An account with no assessment is simply
 *       absent from the map, and callers treat absent as {@code 0} — no evidence is not evidence of abuse.</li>
 *   <li>Never throws. A failed read returns an empty map, so a risk-store outage removes the penalty rather than
 *       failing the feed.</li>
 * </ul>
 */
public interface RiskScores {

    Map<UUID, Double> riskOf(Collection<UUID> userIds);

    /** The answer when no implementation is present. */
    RiskScores NONE = userIds -> Map.of();
}
