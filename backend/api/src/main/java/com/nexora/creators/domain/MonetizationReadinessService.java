package com.nexora.creators.domain;

import com.nexora.auth.api.SecondFactorStatus;
import com.nexora.creators.api.MonetizationReadiness;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.AccountStanding;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.socialgraph.api.SocialGraph;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.UUID;

/**
 * Gathers the account facts behind {@link MonetizationReadinessRules} from the modules that own them, for the
 * caller's own account only.
 *
 * <p>Each fact comes through its owner's {@code api} port — account age, email and phone from {@code identity}, the
 * second factor from {@code auth}, followers from {@code socialgraph}, standing from {@code moderation} — so this
 * service owns no data and decides nothing but the checklist. The account is the session's; there is no id in the
 * route. Every fact returned is one the account can already see about itself elsewhere, and none is anybody else's.
 */
@Service
@EnableConfigurationProperties(MonetizationReadinessProperties.class)
public class MonetizationReadinessService {

    private final AccountDirectory accounts;
    private final SecondFactorStatus secondFactors;
    private final SocialGraph graph;
    private final AccountStanding standing;
    private final MonetizationReadinessProperties thresholds;
    private final Clock clock;

    public MonetizationReadinessService(AccountDirectory accounts, SecondFactorStatus secondFactors,
                                        SocialGraph graph, AccountStanding standing,
                                        MonetizationReadinessProperties thresholds, Clock clock) {
        this.accounts = accounts;
        this.secondFactors = secondFactors;
        this.graph = graph;
        this.standing = standing;
        this.thresholds = thresholds;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public MonetizationReadiness forCaller(NexoraPrincipal actor) {
        UUID me = actor.userId();
        MonetizationReadinessRules.Facts facts = new MonetizationReadinessRules.Facts(
                // The creator/business grant is what unlocks creator tooling, and the principal already carries it.
                actor.hasPermission(Permission.ANALYTICS_CREATOR_INSIGHTS_READ_OWN),
                accounts.createdAt(me).orElse(null),
                graph.counts(me).followers(),
                accounts.hasVerifiedEmail(me),
                accounts.verifiedPhone(me).isPresent(),
                secondFactors.hasSecondFactor(me),
                standing.standingOf(me).activeStrikeWeight());
        return MonetizationReadinessRules.evaluate(facts, thresholds, clock.instant());
    }
}
