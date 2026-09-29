package com.nexora.featureflags.web;

import com.nexora.featureflags.api.FeatureFlags;
import com.nexora.featureflags.api.FlagDefinition;
import com.nexora.featureflags.domain.FeatureFlagService;
import com.nexora.featureflags.domain.FlagRuleValidator;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Duration;
import java.util.List;
import java.util.Map;

/**
 * Feature flags: one read for clients, and the operator surface.
 *
 * <h2>Why the client read is anonymous</h2>
 * Because the flags a client needs earliest are the ones evaluated before there is a session.
 * {@code signup.enabled} decides whether the registration form renders at all, and
 * {@code oauth.google.enabled} decides whether a provider button appears — a button that appears and then
 * returns {@code 501} is exactly what brief §69 forbids. An endpoint that required a session to learn
 * "signup is closed" would leave a client with no way to say anything true.
 *
 * <p>Nothing sensitive is exposed by it. The response is a map of flag key to boolean <em>for this
 * caller</em>: no rules, no percentages, no other account's answer. Learning that you have a feature is
 * something the interface already tells you.
 *
 * <h2>Why writes are split across two permissions</h2>
 * {@code flags:write} changes a rollout; {@code flags:killswitch:write} pulls a switch during an incident.
 * They are different acts — one is a product decision made calmly, the other is an operational decision
 * made at speed — and separating them means a role can be granted the ability to stage a rollout without
 * the ability to turn off messaging for everybody.
 *
 * <p>The check is in the handler rather than in a {@code Guard} because whether a flag is a kill switch is
 * a property of the stored row, so a guard would have to do the same lookup and the ordering would be
 * harder to read. Worth naming a limitation: the annotation demands {@code flags:write} and the kill-switch
 * check is layered on top, so a hypothetical incident-responder role holding only
 * {@code flags:killswitch:write} could not pull a switch. That is not a live problem — {@code RolePermissions}
 * grants both to {@code OPERATIONS_ADMIN} and {@code SUPER_ADMIN} and to nobody else — but creating such a
 * role means inverting this, and it should be found here rather than in production.
 */
@RestController
@RequestMapping("/api/v1")
public class FeatureFlagController {

    private static final Logger log = LoggerFactory.getLogger(FeatureFlagController.class);

    /** How long after full rollout a release flag is considered stale. Two release cycles. */
    private static final Duration STALE_AFTER = Duration.ofDays(60);

    private final FeatureFlags featureFlags;
    private final FeatureFlagService service;
    private final com.nexora.platform.security.audit.AuditRecorder audit;

    public FeatureFlagController(FeatureFlags featureFlags,
                                 FeatureFlagService service,
                                 com.nexora.platform.security.audit.AuditRecorder audit) {
        this.featureFlags = featureFlags;
        this.service = service;
        this.audit = audit;
    }

    // ------------------------------------------------------------------ client read

    /**
     * Every flag resolved for the caller.
     *
     * <p>A map rather than a list of enabled keys, so a client can tell "off" from "this build does not
     * know that flag" — the second means the client is stale and needs different handling.
     */
    @GetMapping("/flags")
    @PermitAnonymous(reason = "signup.enabled and the oauth provider flags are read before a session "
            + "exists, and a client that cannot learn a feature is unavailable will render a control "
            + "that cannot work")
    public ResponseEntity<Map<String, Boolean>> myFlags(NexoraPrincipal principal) {
        // Built from the current request rather than from the principal argument alone, so the platform
        // and app-version headers are honoured for anonymous callers too.
        return ResponseEntity.ok(featureFlags.resolveAll(
                com.nexora.featureflags.api.EvaluationContext.of(
                        principal,
                        com.nexora.platform.web.RequestContext.platform().orElse(null),
                        com.nexora.platform.web.RequestContext.appVersion().orElse(null),
                        null,
                        null)));
    }

    // ------------------------------------------------------------------ operator surface

    /**
     * Every flag definition, including rules and percentages.
     *
     * <p>Distinct from {@link #myFlags} in what it returns, not just in who may call it: this is the
     * configuration, that one is a decision. An operator needs to see why a flag is off for somebody.
     */
    @GetMapping("/admin/flags")
    @RequiresPermission(Permission.FLAGS_READ)
    public ResponseEntity<List<FlagView>> list() {
        List<FlagView> views = service.allDefinitions().values().stream()
                .map(FlagView::of)
                .toList();
        return ResponseEntity.ok(views);
    }

    /**
     * Flags that reached 100% more than two release cycles ago and should be deleted.
     *
     * <p>Brief §54: flags must not become permanent technical debt. Kill switches never appear here — they
     * are permanent by design, and reporting them would train people to ignore the report.
     */
    @GetMapping("/admin/flags/stale")
    @RequiresPermission(Permission.FLAGS_READ)
    public ResponseEntity<List<com.nexora.featureflags.api.StaleFlag>> stale() {
        return ResponseEntity.ok(service.findStale(STALE_AFTER));
    }

    /**
     * Sets a flag's master switch and rollout percentage.
     *
     * <p>The cache is invalidated before the response is written, and {@code CachePort.evict} throws on
     * failure — so a write that could not be published fails the request rather than reporting success. An
     * operator who is told a kill switch was pulled must not have to wonder whether it reached the other
     * instances.
     */
    @PutMapping("/admin/flags/{flagKey}/rollout")
    @RequiresPermission(value = Permission.FLAGS_WRITE, audited = true)
    public ResponseEntity<FlagView> setRollout(@PathVariable String flagKey,
                                               @Valid @RequestBody RolloutRequest request,
                                               NexoraPrincipal principal) {
        FlagDefinition existing = service.definition(flagKey).orElse(null);
        if (existing == null) {
            throw new NexoraException(ErrorCode.NOT_FOUND, "No such flag: " + flagKey);
        }

        // The second half of the permission split. See the class javadoc for why it is here and not in a
        // Guard, and for the limitation it carries.
        if (existing.isOperationalSwitch()
                && !principal.hasPermission(Permission.FLAGS_KILLSWITCH_WRITE)) {
            throw new NexoraException(ErrorCode.FORBIDDEN,
                    "Changing a kill switch requires " + Permission.FLAGS_KILLSWITCH_WRITE);
        }

        boolean updated = service.updateRollout(
                flagKey,
                request.enabled(),
                request.rolloutPercent(),
                service.currentActor().orElse(null));
        if (!updated) {
            // Lost a race with a concurrent delete. Reported as not-found rather than as a conflict,
            // because the flag genuinely is not there any more.
            throw new NexoraException(ErrorCode.NOT_FOUND, "No such flag: " + flagKey);
        }

        // Throws if it cannot be published. Deliberate — see the method javadoc.
        service.invalidate();

        // Logged at warn for a kill switch, info otherwise. A kill switch change is an incident event and
        // belongs at a level an alert can be built on.
        if (existing.isOperationalSwitch()) {
            log.warn("Kill switch '{}' set to enabled={} by {}",
                    flagKey, request.enabled(), principal.userId());
        } else {
            log.info("Flag '{}' set to enabled={} rollout={}% by {}",
                    flagKey, request.enabled(), request.rolloutPercent(), principal.userId());
        }

        FlagDefinition after = service.definition(flagKey).orElse(null);
        return ResponseEntity.ok(FlagView.of(after == null ? existing : after));
    }

    /**
     * A flag's targeting rules, in evaluation order.
     *
     * <p>{@code flags:read}, like the list: an on-call engineer answering "why is this off for her" needs the rules,
     * not the right to change them.
     */
    @GetMapping("/admin/flags/{flagKey}/rules")
    @RequiresPermission(Permission.FLAGS_READ)
    public ResponseEntity<RulesView> rules(@PathVariable String flagKey) {
        FlagDefinition existing = service.definition(flagKey)
                .orElseThrow(() -> new NexoraException(ErrorCode.NOT_FOUND, "No such flag: " + flagKey));
        return ResponseEntity.ok(RulesView.of(existing));
    }

    /**
     * Replaces a flag's targeting rules. The list is the unit: its order is the evaluation order, and the first rule
     * that matches decides ({@code FlagEvaluator}).
     *
     * <p>{@code flags:targeting:write}, audited with the rule list before and after. A kill switch refuses targeting
     * with {@code 422}: {@code isSubsystemAvailable} reads only the master switch, so a rule on one would be saved and
     * then ignored. A release flag marked {@code is_kill_switch} additionally needs {@code flags:killswitch:write},
     * as its rollout does. Like the rollout route, the cache is invalidated before the response, and a change that
     * could not be published fails the request.
     */
    @PutMapping("/admin/flags/{flagKey}/rules")
    @RequiresPermission(value = Permission.FLAGS_TARGETING_WRITE, audited = true)
    public ResponseEntity<RulesView> replaceRules(
            @PathVariable String flagKey,
            @Valid @RequestBody RulesRequest request,
            @org.springframework.web.bind.annotation.RequestHeader(
                    name = com.nexora.platform.web.RequestContext.HEADER_JUSTIFICATION, required = false)
            String justification,
            NexoraPrincipal principal) {
        FlagDefinition existing = service.definition(flagKey)
                .orElseThrow(() -> new NexoraException(ErrorCode.NOT_FOUND, "No such flag: " + flagKey));
        if (existing.type().isOperational()) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE,
                    "A kill switch is on or off for everybody; targeting rules are not evaluated for it.");
        }
        if (existing.isOperationalSwitch()
                && !principal.hasPermission(Permission.FLAGS_KILLSWITCH_WRITE)) {
            throw new NexoraException(ErrorCode.FORBIDDEN,
                    "Changing a kill switch requires " + Permission.FLAGS_KILLSWITCH_WRITE);
        }

        List<com.nexora.featureflags.api.TargetingRule> rules = FlagRuleValidator.validate(
                request.rules() == null ? List.of() : request.rules().stream()
                        .map(rule -> rule == null ? null : new FlagRuleValidator.RuleInput(
                                rule.dimension(), rule.operator(), rule.values(), rule.result()))
                        .toList());

        if (!service.replaceRules(flagKey, rules, principal.userId())) {
            throw new NexoraException(ErrorCode.NOT_FOUND, "No such flag: " + flagKey);
        }
        service.invalidate();

        FlagDefinition after = service.definition(flagKey).orElse(existing);
        audit.record(com.nexora.platform.security.audit.AuditRecorder.Entry.write(principal,
                "flags.rules.replaced", "FEATURE_FLAG", null, null,
                justification == null || justification.isBlank() ? null : justification.strip(),
                Map.of("flagKey", flagKey, "rules", RuleView.all(existing.rules())),
                Map.of("flagKey", flagKey, "rules", RuleView.all(after.rules()))));
        log.info("Flag '{}' targeting replaced with {} rule(s) by {}", flagKey, after.rules().size(),
                principal.userId());
        return ResponseEntity.ok(RulesView.of(after));
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param rules the whole list, in evaluation order; empty clears targeting
     */
    public record RulesRequest(@jakarta.validation.constraints.NotNull
                               @jakarta.validation.constraints.Size(max = FlagRuleValidator.MAX_RULES)
                               List<RuleRequest> rules) {
    }

    /**
     * @param dimension USER_ID, PLATFORM, COUNTRY, APP_VERSION, ROLE, TRUST_LEVEL or REGION
     * @param operator  IN, NOT_IN, GTE or LT
     * @param result    what the flag answers when this rule matches
     */
    public record RuleRequest(@jakarta.validation.constraints.Size(max = 24) String dimension,
                              @jakarta.validation.constraints.Size(max = 16) String operator,
                              @jakarta.validation.constraints.Size(max = FlagRuleValidator.MAX_ACCOUNT_IDS)
                              List<@jakarta.validation.constraints.Size(max = 64) String> values,
                              Boolean result) {
    }

    /** One stored rule. */
    public record RuleView(String dimension, String operator, List<String> values, boolean result) {

        static RuleView of(com.nexora.featureflags.api.TargetingRule rule) {
            return new RuleView(rule.dimension().name(), rule.operator().name(), rule.values(), rule.result());
        }

        static List<RuleView> all(List<com.nexora.featureflags.api.TargetingRule> rules) {
            return rules.stream().map(RuleView::of).toList();
        }
    }

    /**
     * @param evaluable false for a kill switch, whose rules would never be read
     */
    public record RulesView(String flagKey, boolean evaluable, List<RuleView> rules) {

        static RulesView of(FlagDefinition definition) {
            return new RulesView(definition.key(), !definition.type().isOperational(),
                    RuleView.all(definition.rules()));
        }
    }

    /**
     * @param enabled        the master switch
     * @param rolloutPercent 0–100; ignored while {@code enabled} is false, and still validated so that a
     *                       flag re-enabled later does not carry a nonsense percentage
     */
    public record RolloutRequest(boolean enabled,
                                 @Min(0) @Max(100) int rolloutPercent) {
    }

    /**
     * A flag as an operator sees it.
     *
     * <p>Carries the rule <em>count</em> rather than the rules themselves. The full rule list is a
     * separate concern and would make this response grow without bound; the count is what answers "is this
     * flag's answer explained by targeting or by the percentage?", which is the question an operator asks
     * first.
     */
    public record FlagView(String key,
                           String type,
                           boolean enabled,
                           int rolloutPercent,
                           boolean killSwitch,
                           int ruleCount,
                           boolean fullyRolledOut) {

        static FlagView of(FlagDefinition definition) {
            return new FlagView(
                    definition.key(),
                    definition.type().name(),
                    definition.enabled(),
                    definition.rolloutPercent(),
                    definition.isOperationalSwitch(),
                    definition.rules().size(),
                    definition.isFullyRolledOut());
        }
    }
}
