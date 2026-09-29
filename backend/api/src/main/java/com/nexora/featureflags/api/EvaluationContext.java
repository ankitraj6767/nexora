package com.nexora.featureflags.api;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;

import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Everything a flag decision may depend on, and nothing else.
 *
 * <h2>Why this is an explicit object rather than the principal plus the request</h2>
 * Three reasons, and the third is the one that matters.
 *
 * <p>It makes the evaluator <b>pure</b>. {@code FlagEvaluator} takes a definition and one of these and
 * returns a boolean, with no Spring, no database and no clock — so every targeting rule can be unit
 * tested by constructing an input, which is how the tests for this module can cover the combinations
 * that a shell suite could only reach through one composite answer.
 *
 * <p>It makes the dimensions <b>closed</b>. A flag can only target what is on this record, so adding a
 * targeting dimension is a deliberate change here and in {@link RuleDimension} rather than something that
 * accretes because a request happened to have a header available.
 *
 * <p>And it keeps content out of a targeting decision. There is deliberately no post body, no search
 * query and no message text on this object. A flag that varied by content would be a classifier, and one
 * built where nobody would look for it.
 *
 * @param userId      absent for an anonymous caller, which is a real case: {@code signup.enabled} has to
 *                    be evaluable before an account exists
 * @param platform    {@code android}, {@code ios}, {@code web} or {@code admin}, from
 *                    {@code X-Nexora-Platform} — already validated against a pattern by
 *                    {@code NexoraRequestContextFilter}, so it is safe to compare directly
 * @param appVersion  from {@code X-Nexora-App-Version}, likewise pre-validated
 * @param countryCode ISO-3166 alpha-2, from the account, never from a header — a client-supplied country
 *                    would let anybody opt into a geo-gated rollout
 * @param region      the account's data region
 * @param roles       held right now, from {@code identity_user_role}; never from a token claim
 * @param trustLevel  drives whether a risk-gated feature is offered at all
 */
public record EvaluationContext(
        Optional<UUID> userId,
        Optional<String> platform,
        Optional<String> appVersion,
        Optional<String> countryCode,
        Optional<String> region,
        Set<Role> roles,
        Optional<NexoraPrincipal.TrustLevel> trustLevel
) {

    public EvaluationContext {
        // Normalised at construction so no rule has to remember to fold case. The alternative — folding
        // inside the evaluator — means every new dimension is a fresh chance to forget.
        platform = platform.map(value -> value.toLowerCase(Locale.ROOT));
        countryCode = countryCode.map(value -> value.toUpperCase(Locale.ROOT));
        region = region.map(value -> value.toUpperCase(Locale.ROOT));
        roles = roles == null ? Set.of() : Set.copyOf(roles);
    }

    /**
     * The context for a caller we know nothing about.
     *
     * <p>Not a rare path. {@code signup.enabled} and {@code oauth.google.enabled} are read by a client
     * that has no session yet, and both must evaluate rather than throw.
     */
    public static EvaluationContext anonymous() {
        return new EvaluationContext(
                Optional.empty(), Optional.empty(), Optional.empty(),
                Optional.empty(), Optional.empty(), Set.of(), Optional.empty());
    }

    /**
     * Builds a context from an authenticated principal plus the client headers.
     *
     * <p>Country and region come from the principal rather than from a header, which is the security
     * property worth pointing at: a header-supplied country is chosen by the caller, so a geo-staged
     * rollout targeted on one would be opt-in for anybody who read the client source.
     */
    public static EvaluationContext of(NexoraPrincipal principal,
                                       String platform,
                                       String appVersion,
                                       String countryCode,
                                       String region) {
        if (principal == null || principal.isAnonymous()) {
            // Headers are still honoured for an anonymous caller — a platform-gated kill switch has to
            // work before sign-in — but nothing account-derived is invented.
            return new EvaluationContext(
                    Optional.empty(),
                    Optional.ofNullable(platform),
                    Optional.ofNullable(appVersion),
                    Optional.empty(),
                    Optional.empty(),
                    Set.of(),
                    Optional.empty());
        }
        // An explicit country wins; otherwise the principal's own (the account's declared country, loaded with the
        // principal). Never a header — see the class javadoc.
        return new EvaluationContext(
                Optional.of(principal.userId()),
                Optional.ofNullable(platform),
                Optional.ofNullable(appVersion),
                Optional.ofNullable(countryCode != null ? countryCode : principal.countryCode()),
                Optional.ofNullable(region),
                principal.roles(),
                Optional.ofNullable(principal.trustLevel()));
    }

    /**
     * The value this context presents for a dimension, or empty when it has none.
     *
     * <p>Empty is significant rather than incidental: a rule on a dimension the caller cannot supply must
     * not match, and {@code FlagEvaluator} relies on that to keep an anonymous caller out of a
     * country-targeted rollout instead of treating "no country" as "any country".
     */
    public Optional<String> valueFor(RuleDimension dimension) {
        return switch (dimension) {
            case USER_ID -> userId.map(UUID::toString);
            case PLATFORM -> platform;
            case APP_VERSION -> appVersion;
            case COUNTRY -> countryCode;
            case REGION -> region;
            case TRUST_LEVEL -> trustLevel.map(Enum::name);
            // ROLE is the one multi-valued dimension, so it is not answerable here. FlagEvaluator
            // handles it separately against roles(); returning one role would silently mean "the first
            // one", which for an account holding both MODERATOR and USER is a coin flip.
            case ROLE -> Optional.empty();
        };
    }

    /** True when this caller holds any of the named roles. Case-insensitive, tolerant of unknown names. */
    public boolean hasAnyRole(Iterable<String> roleNames) {
        for (String name : roleNames) {
            Optional<Role> parsed = Role.parse(name);
            // An unrecognised role name in a rule matches nothing rather than throwing. A flag row can
            // outlive a role rename, and a 500 on every request is a worse outcome than a rule that
            // stops matching and shows up in the flag's own audit.
            if (parsed.isPresent() && roles.contains(parsed.get())) {
                return true;
            }
        }
        return false;
    }
}
