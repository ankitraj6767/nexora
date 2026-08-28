package com.nexora.platform.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.stereotype.Component;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Refuses to run a production-like process in an unsafe configuration.
 *
 * <p>Every check here exists because the corresponding mistake is easy to make, silent, and severe.
 * Failing loudly at startup is the cheapest possible time to catch them — before the load balancer
 * routes a single request.
 *
 * <p>Runs as an {@link ApplicationListener} on {@code ApplicationReadyEvent} rather than as a bean
 * post-processor so that the failure message is the last thing in the log rather than buried in a
 * bean-creation stack.
 */
@Component
public class StartupSafetyValidator implements ApplicationListener<ApplicationReadyEvent> {

    private static final Logger log = LoggerFactory.getLogger(StartupSafetyValidator.class);

    private final NexoraProperties properties;

    public StartupSafetyValidator(NexoraProperties properties) {
        this.properties = properties;
    }

    @Override
    public void onApplicationEvent(ApplicationReadyEvent event) {
        List<String> violations = new ArrayList<>();
        NexoraProperties.Env env = properties.env();

        if (env.isProductionLike()) {
            checkNoDotEnvFile(violations);
            checkNoPlaceholderSecrets(violations);
            checkAsymmetricJwt(violations);
            checkBootstrapAdminDisabled(violations);
            checkSecureUrls(violations);
            checkStorageProvider(violations);
            checkMalwareScannerConfigured(violations);
        }

        // Applies in every environment: a weak or absent cursor key makes cursors forgeable, which
        // defeats the scraping control in THREAT_MODEL.md T-15.
        checkCursorKey(violations);

        if (!violations.isEmpty()) {
            String message = "Refusing to start in %s: %d configuration safety violation(s):%n  - %s"
                    .formatted(env, violations.size(), String.join("\n  - ", violations));
            log.error(message);
            throw new IllegalStateException(message);
        }

        log.info("Startup safety checks passed for env={} (product={})",
                env, properties.branding().productName());
    }

    /**
     * A {@code .env} file in a production container almost always means a developer's local
     * configuration was baked into an image, which is how local credentials reach production.
     */
    private void checkNoDotEnvFile(List<String> violations) {
        for (String candidate : List.of(".env", "../.env", "/app/.env")) {
            if (Files.exists(Path.of(candidate))) {
                violations.add("a .env file is present at '" + candidate
                        + "'. Production configuration must come from Secrets Manager / SSM only.");
            }
        }
    }

    private void checkNoPlaceholderSecrets(List<String> violations) {
        checkSecret(violations, "nexora.jwt.secret", properties.jwt().secret());
        checkSecret(violations, "nexora.cursor.signing-key", properties.cursor().signingKey());
        if (properties.bootstrap().adminPassword() != null) {
            checkSecret(violations, "nexora.bootstrap.admin-password",
                    properties.bootstrap().adminPassword());
        }
    }

    private void checkSecret(List<String> violations, String key, SecretString secret) {
        if (secret == null || secret.isEmpty()) {
            return;
        }
        if (secret.isPlaceholder()) {
            // The value itself is never logged - only the key name.
            violations.add(key + " still holds a placeholder value from .env.example.");
        }
    }

    /**
     * HMAC signing means every service that can verify a token can also mint one. Acceptable locally;
     * unacceptable anywhere real. {@code CANONICAL_DECISIONS.md} §2 and {@code THREAT_MODEL.md} §11.1.
     */
    private void checkAsymmetricJwt(List<String> violations) {
        if (properties.jwt().isHmac()) {
            violations.add("nexora.jwt.algorithm is '" + properties.jwt().algorithm()
                    + "'. Staging and production require an asymmetric algorithm (RS256/ES256).");
        }
        if (!properties.jwt().isHmac()
                && (isBlank(properties.jwt().privateKeyPem()) || isBlank(properties.jwt().publicKeyPem()))) {
            violations.add("nexora.jwt.private-key-pem / public-key-pem must be set for "
                    + properties.jwt().algorithm() + ".");
        }
    }

    /** A bootstrap admin with a known password is a backdoor. It exists for local development only. */
    private void checkBootstrapAdminDisabled(List<String> violations) {
        if (properties.bootstrap().adminEnabled()) {
            violations.add("nexora.bootstrap.admin-enabled is true. "
                    + "This is permitted only in local and test environments.");
        }
    }

    private void checkSecureUrls(List<String> violations) {
        record NamedUrl(String key, String value) {
        }
        List.of(new NamedUrl("nexora.branding.web-base-url", properties.branding().webBaseUrl()),
                        new NamedUrl("nexora.branding.admin-base-url", properties.branding().adminBaseUrl()),
                        new NamedUrl("nexora.branding.api-base-url", properties.branding().apiBaseUrl()),
                        new NamedUrl("nexora.storage.cdn-base-url", properties.storage().cdnBaseUrl()))
                .forEach(named -> {
                    if (named.value() != null && named.value().startsWith("http://")) {
                        violations.add(named.key() + " uses plaintext http. TLS is required.");
                    }
                });
    }

    /**
     * The local filesystem storage provider routes uploaded bytes through the application.
     *
     * <p>That is the one thing {@code adr/0004} exists to prevent: a 512 MiB upload occupying a request
     * thread is a denial-of-service primitive, and origin-served media is a cost incident. The provider is
     * genuinely useful locally — it lets somebody work on the media pipeline without MinIO — so rather than
     * deleting it, the environment where it would matter refuses it.
     */
    private void checkStorageProvider(List<String> violations) {
        String provider = properties.storage().provider();
        if (provider != null && !"s3".equalsIgnoreCase(provider)) {
            violations.add("nexora.storage.provider is '" + provider
                    + "'. Only 's3' is permitted outside local and test: any other provider proxies "
                    + "media bytes through the application, which adr/0004 forbids.");
        }
    }

    /**
     * Media accepted without a scan is media served without a scan.
     *
     * <p>{@code noop} is correct locally and is a hole in production. The pipeline <b>fails closed</b> when
     * a scanner is configured and unreachable, so the dangerous state is not "scanner down" — it is
     * "scanner never configured", which looks identical to a healthy system.
     */
    private void checkMalwareScannerConfigured(List<String> violations) {
        String scanner = properties.providers().malwareScanner();
        if (scanner == null || scanner.isBlank() || "noop".equalsIgnoreCase(scanner)) {
            violations.add("nexora.providers.malware-scanner is 'noop'. Uploaded media would be promoted "
                    + "to the CDN unscanned. Configure a scanner or do not run this environment.");
        }
    }

    private void checkCursorKey(List<String> violations) {
        SecretString key = properties.cursor().signingKey();
        if (key == null || key.isEmpty()) {
            violations.add("nexora.cursor.signing-key is not set. "
                    + "Cursors would be unsigned and therefore replayable across accounts.");
            return;
        }
        if (key.length() < 32) {
            violations.add("nexora.cursor.signing-key is shorter than 32 characters.");
        }
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
