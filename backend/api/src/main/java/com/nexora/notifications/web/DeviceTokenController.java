package com.nexora.notifications.web;

import com.nexora.notifications.domain.DeviceTokenService;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.web.RequestContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Push registration for the caller's own devices.
 *
 * <p>{@code PUT} registers (idempotent: the same token twice is one row), and the unregister is a {@code POST} with
 * the token in the body rather than a {@code DELETE} with it in the path — a push token is a device identifier, and
 * a path ends up in access logs.
 */
@RestController
@RequestMapping("/api/v1/notifications/devices")
public class DeviceTokenController {

    private final DeviceTokenService devices;

    public DeviceTokenController(DeviceTokenService devices) {
        this.devices = devices;
    }

    @PutMapping
    @RequiresPermission(Permission.NOTIFICATIONS_WRITE_OWN)
    public DeviceTokenService.Registered register(@Valid @RequestBody RegisterRequest request,
                                                  HttpServletRequest http) {
        return devices.register(CurrentPrincipal.require(), request.token(), request.provider(),
                request.platform(), http.getHeader(RequestContext.HEADER_APP_VERSION),
                http.getHeader(RequestContext.HEADER_DEVICE_ID));
    }

    @PostMapping("/unregister")
    @RequiresPermission(Permission.NOTIFICATIONS_WRITE_OWN)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void unregister(@Valid @RequestBody UnregisterRequest request) {
        devices.unregister(CurrentPrincipal.require(), request.token());
    }

    /** The caller's registered devices, without the tokens themselves. */
    @GetMapping
    @RequiresPermission(Permission.NOTIFICATIONS_READ_OWN)
    public List<DeviceView> list() {
        return devices.active(CurrentPrincipal.require().userId()).stream()
                .map(device -> new DeviceView(device.getId(), device.getProvider(), device.getPlatform(),
                        device.getAppVersion(), device.getCreatedAt(), device.getLastSuccessAt()))
                .toList();
    }

    public record RegisterRequest(
            @NotBlank @Size(max = 500) String token,
            @NotBlank @Size(max = 8) String provider,
            @NotBlank @Size(max = 16) String platform
    ) {
        @Override
        public String toString() {
            return "RegisterRequest[provider=%s, platform=%s]".formatted(provider, platform);
        }
    }

    public record UnregisterRequest(@NotBlank @Size(max = 500) String token) {
        @Override
        public String toString() {
            return "UnregisterRequest[token withheld]";
        }
    }

    public record DeviceView(UUID id, String provider, String platform, String appVersion, Instant createdAt,
                             Instant lastSuccessAt) {
    }
}
