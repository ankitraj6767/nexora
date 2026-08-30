package com.nexora.featureflags.domain;

import com.nexora.featureflags.api.AppVersion;
import com.nexora.featureflags.api.EvaluationContext;
import com.nexora.featureflags.api.FlagDefinition;
import com.nexora.featureflags.api.RuleDimension;
import com.nexora.featureflags.api.RuleOperator;
import com.nexora.featureflags.api.TargetingRule;
import com.nexora.platform.security.NexoraPrincipal;

import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.zip.CRC32;

/**
 * Decides whether a flag is on for a caller. Pure: no Spring, no database, no clock, no randomness.
 *
 * <h2>The order, which is the whole contract</h2>
 * <ol>
 *   <li><b>Master switch.</b> {@code enabled = false} is off for everybody, whatever the rules say.
 *       This is what makes a kill switch a kill switch: one column, no reasoning about targeting.</li>
 *   <li><b>Rules, in {@code sortOrder}.</b> The <em>first</em> rule that matches decides and evaluation
 *       stops. Not "all rules must pass", not "any rule allows" — first match wins.</li>
 *   <li><b>Percentage.</b> Reached only when no rule matched. A rule set that decides for everybody makes
 *       the percentage dead, which is correct and is why rules come first: an explicit allow-list must not
 *       be subject to a 10% dice roll.</li>
 * </ol>
 *
 * <h2>Why first-match-wins rather than a boolean expression</h2>
 * Because a person has to be able to predict this during an incident, at speed, from a list of rows.
 * First-match-wins is readable top to bottom and needs no precedence table. The cost is that it cannot
 * express "A and B", which in practice is fine — two dimensions that must both hold is a rule set that
 * wants a real segmentation service, and adding one to a flag table produces something nobody can debug.
 *
 * <h2>Why the percentage bucket is CRC32 and not a random number</h2>
 * Two properties are needed, and randomness has neither.
 *
 * <p><b>Stability.</b> The same account must get the same answer on every request. A random draw per
 * request would flip a user in and out of a feature between page loads, which is a broken product and an
 * experiment readout that means nothing. So the bucket is a hash of {@code (flagKey, userId)}.
 *
 * <p><b>Independence across flags.</b> The key is part of the hash, so an account at bucket 3 for one flag
 * is not at bucket 3 for every flag. Hashing the user id alone would mean the same unlucky 10% receive
 * every single staged rollout — they would experience the product as permanently experimental, and any
 * correlation between two experiments would be an artefact of the bucketing rather than a finding.
 *
 * <p>CRC32 rather than SHA-256 because this is not a security boundary — knowing your own bucket lets you
 * learn whether you have a feature, which the UI already tells you — and it is evaluated on every request
 * for potentially dozens of flags. It is deliberately <b>not</b> {@code String.hashCode}, which is not
 * stable across JVM implementations and would silently re-bucket every user on a JVM change.
 *
 * <h2>Anonymous callers and the percentage</h2>
 * An anonymous caller has no stable identity, so there is no bucket to compute. Rather than draw randomly
 * — which reintroduces the flip-flop — a percentage rollout is <b>off</b> for anonymous callers unless it
 * is at 100%. This is stated because it has a real consequence: a staged rollout of anything on a
 * pre-auth screen reaches nobody until it hits 100, and a flag that needs to be staged pre-auth has to be
 * targeted by platform or app version instead.
 */
public final class FlagEvaluator {

    private FlagEvaluator() {
    }

    /**
     * Evaluates a flag.
     *
     * @param definition the flag; {@code null} is treated as an absent flag and returns false
     * @param context    who is asking
     */
    public static boolean isEnabled(FlagDefinition definition, EvaluationContext context) {
        // An unknown flag is OFF. This is the fail-closed direction and it matters: a typo in a call site
        // (`serch.enabled`) must not enable a feature, and a flag deleted before its call site was removed
        // must not turn the feature on for everybody.
        if (definition == null || !definition.enabled()) {
            return false;
        }
        if (context == null) {
            return false;
        }

        for (TargetingRule rule : definition.rules()) {
            if (matches(rule, context)) {
                // First match decides. Stop.
                return rule.result();
            }
        }

        return withinRollout(definition, context);
    }

    // ------------------------------------------------------------------ rules

    private static boolean matches(TargetingRule rule, EvaluationContext context) {
        if (rule.dimension() == RuleDimension.ROLE) {
            // The one multi-valued dimension. IN means "holds any of these"; NOT_IN means "holds none of
            // them" — and note that an account with no roles at all satisfies NOT_IN, which is correct:
            // it genuinely holds none of them, unlike a caller who simply cannot supply the dimension.
            boolean holds = context.hasAnyRole(rule.values());
            return rule.operator() == RuleOperator.NOT_IN ? !holds : holds;
        }

        Optional<String> actual = context.valueFor(rule.dimension());
        if (actual.isEmpty()) {
            // A rule on a dimension the caller cannot supply does not match, in EITHER direction.
            //
            // The NOT_IN case is the subtle one and getting it wrong is a real disclosure: if a missing
            // value satisfied NOT_IN, then a rule excluding one country would be satisfied by every
            // anonymous caller — so "everybody except IN" would include exactly the callers whose country
            // is unknown, which is the opposite of a geo restriction.
            return false;
        }

        return switch (rule.operator()) {
            case IN -> containsIgnoringCase(rule, actual.get());
            case NOT_IN -> !containsIgnoringCase(rule, actual.get());
            case GTE -> atLeast(rule, actual.get()).orElse(false);
            // Strictly below is the negation of at-least, but only when the comparison could be made at
            // all — an unparseable value must not satisfy LT by falling out of GTE.
            case LT -> atLeast(rule, actual.get()).map(atLeast -> !atLeast).orElse(false);
        };
    }

    private static boolean containsIgnoringCase(TargetingRule rule, String actual) {
        // TargetingRule already folded its own values for the case-insensitive dimensions, so only the
        // context side needs folding here — and only for those same dimensions.
        String candidate = switch (rule.dimension()) {
            case PLATFORM, COUNTRY, REGION, TRUST_LEVEL -> actual.toUpperCase(Locale.ROOT);
            default -> actual;
        };
        return rule.values().contains(candidate);
    }

    /**
     * Whether the caller's value for an ordered dimension is at least the rule's threshold.
     *
     * <p>Returns empty when either side is unparseable, which means the rule does not match — failing
     * closed for a malformed rule value written by an operator and for a malformed version from a client.
     *
     * <h2>Trust level is compared with {@code atLeast}, never by ordinal</h2>
     * This is the trap the enum was built to avoid and it is worth spelling out. {@code TrustLevel} is
     * declared {@code T0(0), T1(1), T2(2), T3(3), TR(-1)} — so {@code TR}, which means <em>restricted</em>
     * and is the <em>lowest</em> trust there is, has the <em>highest</em> ordinal. An ordinal comparison
     * would therefore rank a restricted account above {@code T3}, and every rule written as
     * "TRUST_LEVEL GTE T2" — the shape used to keep a feature away from brand-new and abusive accounts —
     * would match exactly the accounts it was written to exclude.
     *
     * <p>{@code TrustLevel.atLeast} encodes the real rule ({@code this != TR && level >= other.level}), so
     * a restricted account satisfies no threshold at all. Using it also means a future trust level added
     * out of declaration order cannot silently invert anything here.
     */
    private static Optional<Boolean> atLeast(TargetingRule rule, String actual) {
        return switch (rule.dimension()) {
            case APP_VERSION -> {
                Optional<AppVersion> lhs = AppVersion.parse(actual);
                Optional<AppVersion> rhs = AppVersion.parse(rule.singleValue());
                yield lhs.isPresent() && rhs.isPresent()
                        ? Optional.of(lhs.get().isAtLeast(rhs.get()))
                        : Optional.empty();
            }
            case TRUST_LEVEL -> {
                Optional<NexoraPrincipal.TrustLevel> lhs = parseTrust(actual);
                Optional<NexoraPrincipal.TrustLevel> rhs = parseTrust(rule.singleValue());
                yield lhs.isPresent() && rhs.isPresent()
                        ? Optional.of(lhs.get().atLeast(rhs.get()))
                        : Optional.empty();
            }
            // TargetingRule's constructor refuses an ordered operator on an unordered dimension, so this
            // is unreachable. Returning empty rather than throwing keeps a corrupted row from taking a
            // request down.
            default -> Optional.empty();
        };
    }

    private static Optional<NexoraPrincipal.TrustLevel> parseTrust(String value) {
        try {
            return Optional.of(NexoraPrincipal.TrustLevel.valueOf(value.trim().toUpperCase(Locale.ROOT)));
        } catch (IllegalArgumentException | NullPointerException e) {
            return Optional.empty();
        }
    }

    // ------------------------------------------------------------------ percentage

    private static boolean withinRollout(FlagDefinition definition, EvaluationContext context) {
        int percent = definition.rolloutPercent();
        if (percent >= 100) {
            return true;
        }
        if (percent <= 0) {
            return false;
        }
        Optional<UUID> userId = context.userId();
        if (userId.isEmpty()) {
            // No stable identity, so no stable bucket. Off rather than randomised — see the class javadoc.
            return false;
        }
        return bucketOf(definition.key(), userId.get()) < percent;
    }

    /**
     * The account's bucket for this flag: a stable value in 0..99.
     *
     * <p>Package-visible so a test can assert the two properties that matter — that it is stable for a
     * given pair, and that it differs across flag keys for the same account. Both are invisible from
     * {@link #isEnabled} alone, because a broken bucket still returns a plausible boolean.
     */
    static int bucketOf(String flagKey, UUID userId) {
        CRC32 crc = new CRC32();
        // Length-prefixed rather than concatenated. The key and the id are both variable-length in
        // principle, and `a` + `bc` colliding with `ab` + `c` would put two flags on the same bucket for
        // the same user — reintroducing exactly the cross-flag correlation the key is here to break.
        crc.update(String.valueOf(flagKey.length()).getBytes(StandardCharsets.UTF_8));
        crc.update((byte) ':');
        crc.update(flagKey.getBytes(StandardCharsets.UTF_8));
        crc.update((byte) '|');
        crc.update(userId.toString().getBytes(StandardCharsets.UTF_8));
        // getValue() is unsigned in a long, so no need to mask off a sign bit.
        return (int) (crc.getValue() % 100L);
    }
}
