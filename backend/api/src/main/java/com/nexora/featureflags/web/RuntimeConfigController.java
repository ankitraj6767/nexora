package com.nexora.featureflags.web;

import com.nexora.featureflags.domain.RuntimeConfigService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.web.RequestContext;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * Runtime configuration: the code-defined catalogue of overridable settings, their effective values, and history.
 *
 * <p>{@code GET /api/v1/meta/config} publishes the effective limits, so a change made here is what clients are told
 * as well as what the server enforces.
 */
@RestController
@RequestMapping("/api/v1/admin/config")
public class RuntimeConfigController {

    private final RuntimeConfigService config;

    public RuntimeConfigController(RuntimeConfigService config) {
        this.config = config;
    }

    /** Every overridable setting: type, bounds, default, override and effective value. */
    @GetMapping
    @RequiresPermission(Permission.CONFIG_READ)
    public List<RuntimeConfigService.Setting> list() {
        return config.list();
    }

    /**
     * Sets or clears one override.
     *
     * <p>{@code value: null} reverts to the default. {@code ratelimit.*} keys additionally need
     * {@code config:ratelimit:write}. {@code 400 VALIDATION_FAILED} (field {@code value}, code
     * {@code OUT_OF_BOUNDS}) outside the setting's hard bounds; {@code 404} for an unknown key; {@code 409 CONFLICT}
     * when {@code expectedVersion} is stale.
     */
    @PutMapping
    @RequiresPermission(value = Permission.CONFIG_WRITE, stepUpMinutes = 15, requiresJustification = true,
            audited = true)
    public RuntimeConfigService.Setting write(@Valid @RequestBody ConfigWriteRequest request,
                                              @RequestHeader(RequestContext.HEADER_JUSTIFICATION)
                                              String justification) {
        return config.write(CurrentPrincipal.require(), request.key().strip(),
                request.value() == null || request.value().isBlank() ? null : request.value(),
                request.expectedVersion(), justification);
    }

    @GetMapping("/{key}")
    @RequiresPermission(Permission.CONFIG_READ)
    public RuntimeConfigService.Setting read(@PathVariable String key) {
        return config.read(key);
    }

    /** Every change to one key, newest first, including reverts ({@code newValue: null}). */
    @GetMapping("/{key}/history")
    @RequiresPermission(Permission.CONFIG_READ)
    public Page<RuntimeConfigService.HistoryEntry> history(
            @PathVariable String key,
            @RequestParam(name = "cursor", required = false) String cursor,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return config.history(CurrentPrincipal.require(), key, cursor, limit);
    }

    /**
     * @param key             a catalogue key, e.g. {@code limits.post-body-max-chars}
     * @param value           in the setting's format (a whole number, or an ISO-8601 duration); null to revert
     * @param expectedVersion the {@code version} you read; omit to write unconditionally
     */
    public record ConfigWriteRequest(@NotBlank @Size(max = 120) String key,
                                     @Size(max = 64) String value,
                                     Integer expectedVersion) {
    }
}
