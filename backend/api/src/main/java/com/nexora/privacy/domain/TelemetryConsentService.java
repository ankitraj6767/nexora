package com.nexora.privacy.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.privacy.api.ConsentDecision;
import com.nexora.privacy.api.ConsentPurpose;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.api.TelemetryConsent;
import com.nexora.privacy.infrastructure.ConsentLedgerStore;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * The server-side consent answer, assembled from three sources.
 *
 * <p>All of the judgement is in {@link ConsentRule}; this class does the reads, the batching, the metrics
 * and the fail-closed translation of an exception into a refusal.
 *
 * <h2>Fails closed, and that is the opposite of most of this system</h2>
 * {@code CachePort} reads fail open. The read-budget rate limiters fail open. This fails closed, and the
 * asymmetry is deliberate: those controls protect the system from users, so their failure mode should be
 * "the product still works". This one protects users from the system, and its failure mode has to be "we
 * do not collect". The moment that inverts, an outage becomes a period of unlawful collection — and it is
 * precisely during an outage that nobody is looking at an analytics drop-rate chart.
 *
 * <h2>Every verdict is counted, tagged by reason</h2>
 * {@code nexora_consent_verdicts_total{purpose,reason}}. The reason tag is the whole value of the metric:
 * a drop rate on its own cannot distinguish "our opt-in prompt is not shipping, so nobody has ever been
 * asked" from "users are declining", and those call for opposite responses. The tag set is bounded — a
 * fixed enum crossed with four purposes — so this does not fall foul of the cardinality rules in
 * {@code ObservabilityConfiguration}.
 */
@Service
public class TelemetryConsentService implements TelemetryConsent {

    private static final Logger log = LoggerFactory.getLogger(TelemetryConsentService.class);

    private final AccountDirectory accounts;
    private final PrivacyDecisionService privacy;
    private final ConsentLedgerStore ledger;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public TelemetryConsentService(AccountDirectory accounts,
                                   PrivacyDecisionService privacy,
                                   ConsentLedgerStore ledger,
                                   Clock clock,
                                   ObjectProvider<MeterRegistry> meters) {
        this.accounts = accounts;
        this.privacy = privacy;
        this.ledger = ledger;
        this.clock = clock;
        this.meters = meters;
    }

    @Override
    @Transactional(readOnly = true)
    public Verdict verify(UUID userId, ConsentPurpose purpose) {
        if (userId == null) {
            return counted(purpose, ConsentRule.anonymous());
        }
        try {
            Optional<AccountDirectory.Account> account = accounts.findById(userId);
            if (account.isEmpty()) {
                return counted(purpose, ConsentRule.unknownAccount());
            }
            PrivacySettings settings = privacy.settingsOf(userId);
            Optional<ConsentDecision> latest = ledger.latestFor(userId, purpose);
            return counted(purpose,
                    ConsentRule.decide(account.get(), settings, latest, purpose, clock.instant()));
        } catch (RuntimeException e) {
            // Closed. See the class javadoc for why this is not a fallback to the product default.
            log.error("Consent check for {} purpose {} failed; refusing", userId, purpose, e);
            return counted(purpose, ConsentRule.storeUnavailable());
        }
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Verdict> verify(Collection<UUID> userIds, ConsentPurpose purpose) {
        if (userIds == null || userIds.isEmpty()) {
            return Map.of();
        }
        Set<UUID> ids = new LinkedHashSet<>(userIds);
        ids.remove(null);
        if (ids.isEmpty()) {
            return Map.of();
        }

        Map<UUID, Verdict> verdicts = new HashMap<>(ids.size());
        try {
            // Three batch reads for the whole set, not three per account.
            Map<UUID, AccountDirectory.Account> accountsById = new HashMap<>();
            for (AccountDirectory.Account account : accounts.findAllById(ids)) {
                accountsById.put(account.userId(), account);
            }
            Map<UUID, PrivacySettings> settingsById = privacy.settingsOf(ids);
            Map<UUID, ConsentDecision> ledgerById = ledger.latestFor(ids, purpose);
            Instant now = clock.instant();

            for (UUID id : ids) {
                AccountDirectory.Account account = accountsById.get(id);
                if (account == null) {
                    verdicts.put(id, counted(purpose, ConsentRule.unknownAccount()));
                    continue;
                }
                PrivacySettings settings = settingsById.get(id);
                if (settings == null) {
                    // PrivacyDecisionService guarantees every requested id is present, so this is a
                    // contract violation rather than a missing row. Refused rather than defaulted,
                    // because the one thing we must not do here is guess permissively.
                    log.error("No resolved privacy settings returned for {}; refusing", id);
                    verdicts.put(id, counted(purpose, ConsentRule.storeUnavailable()));
                    continue;
                }
                verdicts.put(id, counted(purpose, ConsentRule.decide(
                        account, settings, Optional.ofNullable(ledgerById.get(id)), purpose, now)));
            }
        } catch (RuntimeException e) {
            log.error("Batch consent check for {} account(s), purpose {}, failed; refusing all",
                    ids.size(), purpose, e);
            for (UUID id : ids) {
                verdicts.put(id, counted(purpose, ConsentRule.storeUnavailable()));
            }
        }
        return Map.copyOf(verdicts);
    }

    private Verdict counted(ConsentPurpose purpose, Verdict verdict) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter("nexora_consent_verdicts_total",
                            "purpose", purpose.name().toLowerCase(java.util.Locale.ROOT),
                            "reason", verdict.reason().tag())
                    .increment();
        }
        return verdict;
    }
}
