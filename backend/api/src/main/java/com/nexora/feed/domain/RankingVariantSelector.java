package com.nexora.feed.domain;

import com.nexora.featureflags.api.EvaluationContext;
import com.nexora.featureflags.api.FeatureFlags;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.web.RequestContext;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Component;

/**
 * Which ranking variant an account gets.
 *
 * <h2>Bucketing is the flag's, not ours</h2>
 * {@code featureflags}' evaluator already buckets deterministically per account (a CRC32 over the flag key and the
 * account id against {@code rollout_percent}), so an account sees the same variant on every page and every device
 * for as long as the percentage holds. This class adds no hashing of its own — a second bucketing scheme would let
 * the recorded variant and the served variant disagree.
 *
 * <h2>Every doubt is CONTROL</h2>
 * The experiment off, the {@code recommendations.enabled} kill switch pulled ("off falls back to non-personalised
 * ranking", V1011), an anonymous caller, or any failure reading the flag: CONTROL. {@link FeatureFlags#isEnabled}
 * already fails closed; the catch here is for the context construction around it.
 */
@Component
@EnableConfigurationProperties(FeedPersonalisationProperties.class)
public class RankingVariantSelector {

    private static final Logger log = LoggerFactory.getLogger(RankingVariantSelector.class);

    /** The V1011 kill switch whose description promises a non-personalised fallback. */
    static final String RECOMMENDATIONS_KILL_SWITCH = "recommendations.enabled";

    private final FeatureFlags flags;
    private final FeedPersonalisationProperties properties;

    public RankingVariantSelector(FeatureFlags flags, FeedPersonalisationProperties properties) {
        this.flags = flags;
        this.properties = properties;
    }

    /** Whether the experiment machinery runs at all. */
    public boolean experimentEnabled() {
        return properties.enabled();
    }

    public String flagKey() {
        return properties.flagKey();
    }

    public RankingVariant variantFor(NexoraPrincipal viewer) {
        if (!properties.enabled() || viewer == null || viewer.isAnonymous()) {
            return RankingVariant.CONTROL;
        }
        try {
            if (!flags.isSubsystemAvailable(RECOMMENDATIONS_KILL_SWITCH)) {
                return RankingVariant.CONTROL;
            }
            EvaluationContext context = EvaluationContext.of(viewer,
                    RequestContext.platform().orElse(null),
                    RequestContext.appVersion().orElse(null),
                    null, null);
            return flags.isEnabled(properties.flagKey(), context) ? RankingVariant.TREATMENT : RankingVariant.CONTROL;
        } catch (RuntimeException e) {
            log.warn("Ranking variant could not be evaluated; serving CONTROL: {}", e.getMessage());
            return RankingVariant.CONTROL;
        }
    }
}
