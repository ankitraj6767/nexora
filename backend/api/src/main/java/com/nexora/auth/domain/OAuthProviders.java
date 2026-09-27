package com.nexora.auth.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.outbound.PemKeys;
import com.nimbusds.jose.JOSEObjectType;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.ECDSASigner;
import com.nimbusds.jose.jwk.source.JWKSource;
import com.nimbusds.jose.jwk.source.JWKSourceBuilder;
import com.nimbusds.jose.proc.JWSVerificationKeySelector;
import com.nimbusds.jose.proc.SecurityContext;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import com.nimbusds.jwt.proc.DefaultJWTProcessor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.interfaces.ECPrivateKey;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

/**
 * The provider side of Google and Apple sign-in: the authorization URL, the code exchange, and ID-token
 * verification against the provider's published keys.
 *
 * <h2>What a verified ID token has to satisfy</h2>
 * A signature by a key in the provider's JWKS (RS256 only — {@code none} and HMAC are never accepted, which is
 * the whole class of "alg confusion" bugs), the provider's issuer, an audience that is one of <em>our</em> client
 * ids (a token minted for another app proves nothing to us), an expiry in the future with one minute of skew, and a
 * non-blank subject. The nonce is checked by {@link OAuthService}, which owns the single-use record.
 *
 * <h2>Keys are fetched, cached and rotated by Nimbus</h2>
 * {@code JWKSourceBuilder} caches the key set, refreshes it ahead of expiry and re-fetches on an unknown
 * {@code kid}, so a provider key rotation needs nothing from us. The JWKS and token endpoints are fixed configuration,
 * never caller input, so there is no SSRF surface here.
 */
@Component
@EnableConfigurationProperties(OAuthProperties.class)
public class OAuthProviders implements com.nexora.auth.api.SignInMethods {

    private static final Logger log = LoggerFactory.getLogger(OAuthProviders.class);
    private static final Duration SKEW = Duration.ofSeconds(60);

    private final OAuthProperties properties;
    private final HttpClient http;
    private final Clock clock;
    private final ObjectMapper json = new ObjectMapper();
    private final Map<OAuthProvider, DefaultJWTProcessor<SecurityContext>> processors =
            new EnumMap<>(OAuthProvider.class);
    private final ECPrivateKey appleKey;

    @Autowired
    public OAuthProviders(OAuthProperties properties, Clock clock) {
        this(properties, HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build(), clock);
    }

    OAuthProviders(OAuthProperties properties, HttpClient http, Clock clock) {
        this.properties = properties;
        this.http = http;
        this.clock = clock;
        if (properties.google().configured()) {
            processors.put(OAuthProvider.GOOGLE, processor(properties.google().jwks()));
            log.info("Google sign-in is configured ({} audience(s))", properties.google().audiences().size());
        }
        if (properties.apple().configured()) {
            // Fail fast: an unreadable key would otherwise surface as a failed sign-in for every user.
            this.appleKey = (ECPrivateKey) PemKeys.pkcs8(properties.apple().privateKey().reveal(), "EC");
            processors.put(OAuthProvider.APPLE, processor(properties.apple().jwks()));
            log.info("Apple sign-in is configured ({} audience(s))", properties.apple().audiences().size());
        } else {
            this.appleKey = null;
        }
    }

    private static DefaultJWTProcessor<SecurityContext> processor(String jwksUri) {
        try {
            JWKSource<SecurityContext> keys = JWKSourceBuilder.create(java.net.URI.create(jwksUri).toURL())
                    .retrying(true)
                    .build();
            DefaultJWTProcessor<SecurityContext> processor = new DefaultJWTProcessor<>();
            processor.setJWSKeySelector(new JWSVerificationKeySelector<>(JWSAlgorithm.RS256, keys));
            // Claims are checked by hand below, where the messages and the skew are ours.
            processor.setJWTClaimsSetVerifier((claims, context) -> { });
            // Google sends no typ; Apple sends none either. Accept absent or JWT.
            processor.setJWSTypeVerifier((type, context) -> {
                if (type != null && !JOSEObjectType.JWT.equals(type)) {
                    throw new com.nimbusds.jose.proc.BadJOSEException("Unexpected typ " + type);
                }
            });
            return processor;
        } catch (java.net.MalformedURLException | IllegalArgumentException e) {
            throw new IllegalStateException("The configured JWKS URI is not a URL: " + jwksUri, e);
        }
    }

    public boolean configured(OAuthProvider provider) {
        return processors.containsKey(provider);
    }

    @Override
    public boolean googleSignIn() {
        return configured(OAuthProvider.GOOGLE);
    }

    @Override
    public boolean appleSignIn() {
        return configured(OAuthProvider.APPLE);
    }

    public List<OAuthProvider> configuredProviders() {
        return List.copyOf(processors.keySet());
    }

    // ------------------------------------------------------------------ authorization

    /** Where to send the browser. PKCE for Google; Apple posts the result back ({@code form_post}). */
    public String authorizationUrl(OAuthProvider provider, String redirectUri, String state, String nonce,
                                   String codeChallenge) {
        requireConfigured(provider);
        Map<String, String> query = new LinkedHashMap<>();
        if (provider == OAuthProvider.GOOGLE) {
            query.put("client_id", properties.google().clientId());
            query.put("redirect_uri", redirectUri);
            query.put("response_type", "code");
            query.put("scope", "openid email profile");
            query.put("state", state);
            query.put("nonce", nonce);
            query.put("code_challenge", codeChallenge);
            query.put("code_challenge_method", "S256");
            query.put("prompt", "select_account");
            return properties.google().authorizationUrl() + "?" + form(query);
        }
        query.put("client_id", properties.apple().servicesId());
        query.put("redirect_uri", redirectUri);
        query.put("response_type", "code");
        query.put("scope", "name email");
        // Required by Apple whenever name or email is requested.
        query.put("response_mode", "form_post");
        query.put("state", state);
        query.put("nonce", nonce);
        return properties.apple().authorizationUrl() + "?" + form(query);
    }

    /** Exchanges an authorization code for the ID token it stands for. */
    public String exchangeCode(OAuthProvider provider, String code, String redirectUri, String codeVerifier) {
        requireConfigured(provider);
        Map<String, String> body = new LinkedHashMap<>();
        body.put("grant_type", "authorization_code");
        body.put("code", code);
        body.put("redirect_uri", redirectUri);
        String tokenUrl;
        if (provider == OAuthProvider.GOOGLE) {
            body.put("client_id", properties.google().clientId());
            body.put("client_secret", properties.google().clientSecret().reveal());
            if (codeVerifier != null && !codeVerifier.isBlank()) {
                body.put("code_verifier", codeVerifier);
            }
            tokenUrl = properties.google().tokenUrl();
        } else {
            body.put("client_id", properties.apple().servicesId());
            body.put("client_secret", appleClientSecret());
            tokenUrl = properties.apple().tokenUrl();
        }
        HttpRequest request = HttpRequest.newBuilder(URI.create(tokenUrl))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(form(body)))
                .build();
        HttpResponse<String> response;
        try {
            response = http.send(request, HttpResponse.BodyHandlers.ofString());
        } catch (IOException e) {
            log.warn("{} token endpoint unreachable: {}", provider, e.getClass().getSimpleName());
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        if (response.statusCode() != 200) {
            // invalid_grant (a used, expired or foreign code) is the common case and is the caller's problem.
            log.info("{} code exchange refused with {}", provider, response.statusCode());
            throw new NexoraException(ErrorCode.OAUTH_FAILED);
        }
        try {
            JsonNode node = json.readTree(response.body());
            String idToken = node.path("id_token").asText("");
            if (idToken.isBlank()) {
                throw new NexoraException(ErrorCode.OAUTH_FAILED);
            }
            return idToken;
        } catch (IOException e) {
            throw new NexoraException(ErrorCode.OAUTH_FAILED);
        }
    }

    /**
     * Apple's client secret: an ES256 JWT signed with the Sign in with Apple key. Five minutes, because it is minted
     * per exchange and there is no reason for it to outlive the request.
     */
    String appleClientSecret() {
        Instant now = clock.instant();
        try {
            SignedJWT jwt = new SignedJWT(
                    new JWSHeader.Builder(JWSAlgorithm.ES256).keyID(properties.apple().keyId()).build(),
                    new JWTClaimsSet.Builder()
                            .issuer(properties.apple().teamId())
                            .subject(properties.apple().servicesId())
                            .audience(properties.apple().issuerValue())
                            .issueTime(Date.from(now))
                            .expirationTime(Date.from(now.plus(Duration.ofMinutes(5))))
                            .build());
            jwt.sign(new ECDSASigner(appleKey));
            return jwt.serialize();
        } catch (com.nimbusds.jose.JOSEException e) {
            throw new IllegalStateException("Could not sign the Apple client secret", e);
        }
    }

    // ------------------------------------------------------------------ verification

    /** What a verified ID token says about the person. */
    public record VerifiedIdentity(OAuthProvider provider, String subject, String email, boolean emailVerified,
                                   String name, String nonce) {
        @Override
        public String toString() {
            return "VerifiedIdentity[provider=%s, emailVerified=%s]".formatted(provider, emailVerified);
        }
    }

    /** @throws NexoraException {@code OAUTH_FAILED} for any token that is not good */
    public VerifiedIdentity verify(OAuthProvider provider, String idToken) {
        requireConfigured(provider);
        JWTClaimsSet claims;
        try {
            claims = processors.get(provider).process(idToken, null);
        } catch (Exception e) {
            log.info("{} ID token rejected: {}", provider, e.getClass().getSimpleName());
            throw new NexoraException(ErrorCode.OAUTH_FAILED);
        }

        List<String> issuers = provider == OAuthProvider.GOOGLE
                ? properties.google().issuers() : List.of(properties.apple().issuerValue());
        List<String> audiences = provider == OAuthProvider.GOOGLE
                ? properties.google().audiences() : properties.apple().audiences();
        Instant now = clock.instant();

        String reason = null;
        if (claims.getIssuer() == null || !issuers.contains(claims.getIssuer())) {
            reason = "issuer";
        } else if (claims.getAudience() == null || claims.getAudience().stream().noneMatch(audiences::contains)) {
            reason = "audience";
        } else if (claims.getExpirationTime() == null
                || claims.getExpirationTime().toInstant().plus(SKEW).isBefore(now)) {
            reason = "expired";
        } else if (claims.getIssueTime() != null && claims.getIssueTime().toInstant().minus(SKEW).isAfter(now)) {
            reason = "issued in the future";
        } else if (claims.getSubject() == null || claims.getSubject().isBlank()
                || claims.getSubject().length() > 255) {
            reason = "subject";
        }
        if (reason != null) {
            log.info("{} ID token rejected: {}", provider, reason);
            throw new NexoraException(ErrorCode.OAUTH_FAILED);
        }

        Object verified = claims.getClaim("email_verified");
        boolean emailVerified = Boolean.TRUE.equals(verified) || "true".equals(String.valueOf(verified));
        String email = stringClaim(claims, "email");
        String name = stringClaim(claims, "name");
        return new VerifiedIdentity(provider, claims.getSubject(), email, emailVerified && email != null, name,
                stringClaim(claims, "nonce"));
    }

    private static String stringClaim(JWTClaimsSet claims, String name) {
        Object value = claims.getClaim(name);
        return value == null || String.valueOf(value).isBlank() ? null : String.valueOf(value).strip();
    }

    private void requireConfigured(OAuthProvider provider) {
        if (!configured(provider)) {
            throw new NexoraException(ErrorCode.NOT_IMPLEMENTED,
                    provider.displayName() + " sign-in isn't available here.");
        }
    }

    private static String form(Map<String, String> values) {
        return values.entrySet().stream()
                .map(e -> URLEncoder.encode(e.getKey(), StandardCharsets.UTF_8) + "="
                        + URLEncoder.encode(e.getValue(), StandardCharsets.UTF_8))
                .collect(Collectors.joining("&"));
    }
}
