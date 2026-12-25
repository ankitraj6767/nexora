package com.nexora.notifications.domain;

import com.nexora.notifications.infrastructure.DeviceTokenRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * Registers and removes push tokens for the caller's own devices.
 */
@Service
public class DeviceTokenService {

    private static final Logger log = LoggerFactory.getLogger(DeviceTokenService.class);

    private static final Set<String> PROVIDERS = Set.of("FCM", "APNS");
    private static final Set<String> PLATFORMS = Set.of("android", "ios");
    /** FCM tokens are opaque base64url-ish strings; APNs tokens are hex. Both fit this and nothing exotic does. */
    private static final Pattern TOKEN = Pattern.compile("^[A-Za-z0-9_:\\-.]{20,500}$");
    /** One person, a phone, a tablet, a few reinstalls. Beyond this is a script. */
    private static final int MAX_ACTIVE_PER_USER = 20;

    private final DeviceTokenRepository tokens;
    private final Clock clock;

    public DeviceTokenService(DeviceTokenRepository tokens, Clock clock) {
        this.tokens = tokens;
        this.clock = clock;
    }

    public record Registered(UUID id, String provider, String platform) {
    }

    /**
     * Registers a token, or moves an existing one to the caller.
     *
     * <p>Moving is the important case: the same token arriving from a different account means somebody else signed
     * in on that phone, and the previous account must stop receiving pushes there.
     */
    @Transactional
    public Registered register(NexoraPrincipal actor, String token, String provider, String platform,
                               String appVersion, String deviceId) {
        String normalisedProvider = provider == null ? "" : provider.strip().toUpperCase(java.util.Locale.ROOT);
        String normalisedPlatform = platform == null ? "" : platform.strip().toLowerCase(java.util.Locale.ROOT);
        if (!PROVIDERS.contains(normalisedProvider)) {
            throw NexoraException.validation("provider", "INVALID", "Use FCM or APNS.");
        }
        if (!PLATFORMS.contains(normalisedPlatform)) {
            throw NexoraException.validation("platform", "INVALID", "Use android or ios.");
        }
        if (token == null || !TOKEN.matcher(token.strip()).matches()) {
            throw NexoraException.validation("token", "INVALID", "That push token isn't valid.");
        }
        String value = token.strip();
        byte[] deviceHash = deviceId == null || deviceId.isBlank() ? null : sha256(deviceId);
        String version = appVersion == null ? null : appVersion.substring(0, Math.min(20, appVersion.length()));

        DeviceTokenEntity entity = tokens.findByTokenForUpdate(value).orElse(null);
        if (entity == null) {
            if (tokens.countActiveForUser(actor.userId()) >= MAX_ACTIVE_PER_USER) {
                throw NexoraException.rateLimited(3600);
            }
            UUID id = Uuid7.generate();
            if (tokens.insertIfAbsent(id, actor.userId(), value, normalisedProvider, normalisedPlatform,
                    deviceHash, version, clock.instant()) == 1) {
                return new Registered(id, normalisedProvider, normalisedPlatform);
            }
            // Another valid registration won the insert. Read its actual row under lock and reassign.
            entity = tokens.findByTokenForUpdate(value)
                    .orElseThrow(() -> new NexoraException(ErrorCode.CONFLICT, "Register the device again."));
        }
        if (!entity.getUserId().equals(actor.userId())) {
            log.info("Push token {} moved to account {}", entity.getId(), actor.userId());
        }
        entity.reassign(actor.userId(), normalisedPlatform, version, deviceHash);
        tokens.save(entity);
        return new Registered(entity.getId(), entity.getProvider(), entity.getPlatform());
    }

    /** Removes a token on sign-out. Only the caller's own; anybody else's is a 404. */
    @Transactional
    public void unregister(NexoraPrincipal actor, String token) {
        if (tokens.deleteOwnToken(token == null ? "" : token.strip(), actor.userId()) != 1) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
    }

    @Transactional(readOnly = true)
    public List<DeviceTokenEntity> active(UUID userId) {
        return tokens.findActiveForUser(userId);
    }

    private static byte[] sha256(String value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
