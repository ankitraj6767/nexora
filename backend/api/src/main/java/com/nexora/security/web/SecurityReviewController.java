package com.nexora.security.web;

import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.web.RequestContext;
import com.nexora.security.domain.AccountRiskService;
import com.nexora.security.domain.LinkReputationService;
import com.nexora.security.domain.SecurityReviewService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Staff security review: anti-abuse signals, account risk and trust overrides, and the link reputation list.
 *
 * <p>Held by {@code SENIOR_MODERATOR}, {@code TRUST_SAFETY_ADMIN}, {@code OPERATIONS_ADMIN} and {@code ADMIN}
 * ({@code security:alert:*}); a {@code MODERATOR} holds none of it. Every write is audited in its own transaction.
 */
@RestController
@RequestMapping("/api/v1/admin/security")
public class SecurityReviewController {

    private final SecurityReviewService review;
    private final AccountRiskService risk;
    private final LinkReputationService links;

    public SecurityReviewController(SecurityReviewService review, AccountRiskService risk,
                                    LinkReputationService links) {
        this.review = review;
        this.risk = risk;
        this.links = links;
    }

    // ------------------------------------------------------------------ signals

    /**
     * Signals, most recently seen first.
     *
     * @param type repeatable or comma-separated {@code SignalType} names
     */
    @GetMapping("/signals")
    @RequiresPermission(Permission.SECURITY_ALERT_READ)
    public Page<SecurityReviewService.SignalView> signals(
            @RequestParam(name = "type", required = false) List<String> type,
            @RequestParam(name = "status", required = false) String status,
            @RequestParam(name = "subjectUserId", required = false) UUID subjectUserId,
            @RequestParam(name = "detector", required = false) String detector,
            @RequestParam(name = "since", required = false)
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) Instant since,
            @RequestParam(name = "minScore", required = false) Double minScore,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return review.list(CurrentPrincipal.require(),
                new SecurityReviewService.Query(type, status, subjectUserId, detector, since, minScore),
                cursor, limit);
    }

    @GetMapping("/signals/{signalId}")
    @RequiresPermission(Permission.SECURITY_ALERT_READ)
    public SecurityReviewService.SignalView signal(@PathVariable UUID signalId) {
        return review.read(signalId);
    }

    /** Marks a signal as real and being handled. */
    @PostMapping("/signals/{signalId}/acknowledge")
    @RequiresPermission(value = Permission.SECURITY_ALERT_TRIAGE, audited = true)
    public SecurityReviewService.SignalView acknowledge(@PathVariable UUID signalId,
                                                        @Valid @RequestBody TriageRequest request) {
        return review.triage(CurrentPrincipal.require(), signalId, "ACKNOWLEDGED", request.note().strip());
    }

    /** Marks a signal as not abuse. It stays on the record and stops counting towards the account's score. */
    @PostMapping("/signals/{signalId}/dismiss")
    @RequiresPermission(value = Permission.SECURITY_ALERT_TRIAGE, audited = true)
    public SecurityReviewService.SignalView dismiss(@PathVariable UUID signalId,
                                                    @Valid @RequestBody TriageRequest request) {
        return review.triage(CurrentPrincipal.require(), signalId, "DISMISSED", request.note().strip());
    }

    /**
     * The four review tiles: suspicious logins, suspected bots, account-takeover sequences, rate-limit violations.
     *
     * @param window ISO-8601 duration, default {@code P7D}, at most {@code P30D}
     * @param top    how many most-signalled accounts to list per group (0..25)
     */
    @GetMapping("/summary")
    @RequiresPermission(Permission.SECURITY_ALERT_READ)
    public SecurityReviewService.Summary summary(
            @RequestParam(name = "window", required = false) String window,
            @RequestParam(name = "top", defaultValue = "5") int top) {
        Duration parsed;
        try {
            parsed = window == null || window.isBlank() ? null : Duration.parse(window.strip());
        } catch (java.time.format.DateTimeParseException e) {
            throw com.nexora.platform.error.NexoraException.validation("window", "INVALID_DURATION",
                    "Use an ISO-8601 duration such as P7D.");
        }
        return review.summary(parsed, top);
    }

    // ------------------------------------------------------------------ account risk

    /** An account's score, level, the factors behind them, and any live override. */
    @GetMapping("/accounts/{userId}/risk")
    @RequiresPermission(value = Permission.SECURITY_ALERT_READ, audited = true)
    public AccountRiskService.RiskView accountRisk(@PathVariable UUID userId) {
        return risk.view(userId);
    }

    /** Recomputes now rather than waiting for the worker. */
    @PostMapping("/accounts/{userId}/risk/recompute")
    @RequiresPermission(value = Permission.SECURITY_ALERT_TRIAGE, audited = true)
    public AccountRiskService.RiskView recompute(@PathVariable UUID userId) {
        risk.recompute(userId);
        return risk.view(userId);
    }

    /** Pins an account's trust level until {@code expiresAt} (at most 90 days). */
    @PutMapping("/accounts/{userId}/trust-level")
    @RequiresPermission(value = Permission.SECURITY_TRUST_LEVEL_OVERRIDE, audited = true)
    public AccountRiskService.RiskView overrideTrust(@PathVariable UUID userId,
                                                     @Valid @RequestBody TrustOverrideRequest request) {
        return risk.override(CurrentPrincipal.require(), userId, request.trustLevel(), request.expiresAt(),
                request.reason().strip());
    }

    /** Removes an override; the computed level applies again. */
    @DeleteMapping("/accounts/{userId}/trust-level")
    @RequiresPermission(value = Permission.SECURITY_TRUST_LEVEL_OVERRIDE, requiresJustification = true,
            audited = true)
    public AccountRiskService.RiskView clearTrust(@PathVariable UUID userId,
                                                  @RequestHeader(RequestContext.HEADER_JUSTIFICATION)
                                                  String justification) {
        return risk.clearOverride(CurrentPrincipal.require(), userId, justification);
    }

    // ------------------------------------------------------------------ link reputation

    @GetMapping("/link-reputation")
    @RequiresPermission(Permission.SECURITY_BLOCKLIST_WRITE)
    public Page<LinkReputationService.Entry> linkReputation(
            @RequestParam(name = "verdict", required = false) String verdict,
            @RequestParam(name = "q", required = false) String q,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return links.list(CurrentPrincipal.require(), verdict, q, cursor, limit);
    }

    /** What a URL or domain would be judged as right now, and which entry decides it. */
    @GetMapping("/link-reputation/check")
    @RequiresPermission(Permission.SECURITY_BLOCKLIST_WRITE)
    public LinkReputationService.CheckResult checkLink(@RequestParam("url") String url) {
        return links.check(url);
    }

    @GetMapping("/link-reputation/{entryId}")
    @RequiresPermission(Permission.SECURITY_BLOCKLIST_WRITE)
    public LinkReputationService.Entry linkEntry(@PathVariable UUID entryId) {
        return links.read(entryId);
    }

    @PostMapping("/link-reputation")
    @RequiresPermission(value = Permission.SECURITY_BLOCKLIST_WRITE, audited = true)
    @ResponseStatus(HttpStatus.CREATED)
    public LinkReputationService.Entry addLink(@Valid @RequestBody LinkEntryRequest request) {
        NexoraPrincipal actor = CurrentPrincipal.require();
        return links.create(actor, request.domain(), request.verdict(), request.reason(), request.expiresAt());
    }

    @PatchMapping("/link-reputation/{entryId}")
    @RequiresPermission(value = Permission.SECURITY_BLOCKLIST_WRITE, audited = true)
    public LinkReputationService.Entry updateLink(@PathVariable UUID entryId,
                                                  @Valid @RequestBody LinkEntryUpdateRequest request) {
        return links.update(CurrentPrincipal.require(), entryId, request.verdict(), request.reason(),
                request.expiresAt(), Boolean.TRUE.equals(request.clearExpiry()));
    }

    @DeleteMapping("/link-reputation/{entryId}")
    @RequiresPermission(value = Permission.SECURITY_BLOCKLIST_WRITE, requiresJustification = true, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteLink(@PathVariable UUID entryId,
                           @RequestHeader(RequestContext.HEADER_JUSTIFICATION) String justification) {
        links.delete(CurrentPrincipal.require(), entryId, justification);
    }

    // ------------------------------------------------------------------ payloads

    public record TriageRequest(@NotBlank @Size(min = 3, max = 500) String note) {
    }

    /**
     * @param trustLevel the level to pin. A typed enum, sanctioned in {@code ApiSurfaceArchTest}
     * @param expiresAt  required, at most 90 days out
     */
    public record TrustOverrideRequest(
            @NotNull com.nexora.platform.security.NexoraPrincipal.TrustLevel trustLevel,
            @NotNull Instant expiresAt,
            @NotBlank @Size(min = 10, max = 500) String reason) {
    }

    /**
     * @param domain    a domain or a URL; stored in canonical form (punycode, lower case, no {@code www.})
     * @param verdict   BLOCKED, SUSPICIOUS or ALLOWED
     * @param expiresAt optional
     */
    public record LinkEntryRequest(
            @NotBlank @Size(max = 2048) String domain,
            @NotBlank @Size(max = 16) String verdict,
            @NotBlank @Size(min = 3, max = 500) String reason,
            Instant expiresAt) {
    }

    public record LinkEntryUpdateRequest(
            @Size(max = 16) String verdict,
            @Size(min = 3, max = 500) String reason,
            Instant expiresAt,
            Boolean clearExpiry) {
    }
}
