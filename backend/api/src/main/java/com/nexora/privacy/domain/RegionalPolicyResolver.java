package com.nexora.privacy.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.privacy.api.PrivacyRegion;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.util.Optional;
import java.util.UUID;

/**
 * Resolves the {@link PrivacyRegion} whose defaults apply to an account.
 *
 * <h2>This class was documented before it existed</h2>
 * {@code PRIVACY_MODEL.md} §8.2 names {@code com.nexora.privacy.domain.RegionalPolicyResolver} and
 * describes a three-source resolution order. Nothing of the sort was implemented, and the reason it
 * mattered is that the class it delegated to — {@code EventIngestService} — did not exist either, so
 * the regional consent matrix was a table in a document with no code behind it. Both arrive together
 * here and in {@code com.nexora.analytics}.
 *
 * <h2>Two of the three documented sources do not exist, and this does not pretend otherwise</h2>
 * The document says region resolves from "the account's declared country, the billing/payout country
 * when present, then a coarse IP-derived country". Only the first is real:
 *
 * <ul>
 *   <li><b>Declared region</b> — {@code identity_user.region}, chosen at signup, validated against the
 *       four profiles by {@code AccountDirectoryService#validateRegionOrThrow} and {@code NOT NULL
 *       DEFAULT 'ROW'}. This is what is used.</li>
 *   <li><b>Billing/payout country</b> — there is no payments or payouts system in the product, so there
 *       is no such country to read. Not a gap to be filled here: it becomes available when monetisation
 *       does.</li>
 *   <li><b>Coarse IP-derived country</b> — there is no geo-IP database, no geo provider, and
 *       {@code RequestContext} deliberately carries no client IP. Adding a guess in its place would be
 *       worse than the absence: an IP-derived country is wrong for anybody on a VPN or a carrier NAT,
 *       and being wrong <em>towards the permissive profile</em> is the failure that matters.</li>
 * </ul>
 *
 * <p>So in practice this resolves the stored region or falls back to the strictest profile. That is
 * strictly narrower than the documented design and never broader, which is why it is safe to ship
 * while the other two sources are absent. {@code TODO.md} records the gap.
 *
 * <h2>Why unresolvable means strictest rather than {@code ROW}</h2>
 * {@code ROW} is a real profile with a real, permissive default (legitimate interest with an opt-out).
 * Using it as the fallback would mean every account we failed to load got the permissive answer, and
 * the most likely reason to fail to load an account during an incident is the database being unwell —
 * so the failure mode would be "collection widens when the system is degraded". {@link
 * PrivacyRegion#strictest()} inverts that.
 */
@Service
public class RegionalPolicyResolver {

    private static final Logger log = LoggerFactory.getLogger(RegionalPolicyResolver.class);

    private final AccountDirectory accounts;

    public RegionalPolicyResolver(AccountDirectory accounts) {
        this.accounts = accounts;
    }

    /**
     * The profile for an account.
     *
     * @param userId the account, or {@code null} for a pre-signup or unauthenticated caller
     * @return the resolved profile, or {@link PrivacyRegion#strictest()} when it cannot be established
     */
    public PrivacyRegion resolve(UUID userId) {
        if (userId == null) {
            // Pre-signup and anonymous callers have no declared region and no other honest source.
            // Strictest, which for telemetry means nothing consent-gated without a recorded decision.
            return PrivacyRegion.strictest();
        }
        return accounts.findById(userId)
                .flatMap(account -> PrivacyRegion.fromStored(account.region()))
                .orElseGet(() -> {
                    // Either the account is gone or the column holds something outside the four
                    // profiles. Both are worth a log line: the column has a CHECK constraint, so an
                    // unparseable value means the constraint and this enum have diverged.
                    log.warn("Could not resolve a privacy region for {}; applying the strictest profile",
                            userId);
                    return PrivacyRegion.strictest();
                });
    }

    /**
     * The profile for an account, without the fallback.
     *
     * <p>For callers that need to distinguish "this account is in {@code ROW}" from "we do not know".
     * The consent ledger is one: {@code privacy_consent_record.region} records the region a decision
     * was made under, and writing a guessed region into an evidentiary record would make the record
     * describe something that never happened.
     */
    public Optional<PrivacyRegion> resolveExact(UUID userId) {
        if (userId == null) {
            return Optional.empty();
        }
        return accounts.findById(userId).flatMap(account -> PrivacyRegion.fromStored(account.region()));
    }
}
