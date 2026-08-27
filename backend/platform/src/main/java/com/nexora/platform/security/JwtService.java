package com.nexora.platform.security;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JOSEObjectType;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.JWSSigner;
import com.nimbusds.jose.JWSVerifier;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.crypto.MACVerifier;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.crypto.RSASSAVerifier;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.interfaces.RSAPrivateKey;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.text.ParseException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Date;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Issues and verifies access tokens.
 *
 * <h2>What is deliberately <em>not</em> in a token</h2>
 * No role. No permission. No display name. No email. The claim set is
 * {@code sub, sid, iat, exp, iss, aud, jti, amr} and nothing else.
 *
 * <p>Two reasons. First, revocation: roles resolved per request from the database mean a suspension or
 * an offboarding takes effect within the principal cache TTL instead of at token expiry
 * ({@code adr/0007}). Second, size and leakage: a token travels in headers, appears in proxy logs, and
 * is stored on devices — the less it says about a person, the better.
 *
 * <h2>Algorithm</h2>
 * HS256 is permitted only in {@code local} and {@code test}. Staging and production require RS256, and
 * {@link com.nexora.platform.config.StartupSafetyValidator} refuses to start otherwise. The reason is
 * blast radius: with HMAC, anything that can verify a token can also mint one.
 *
 * <p>The verifier pins the accepted algorithm. An {@code alg} of {@code none}, or an HS256 token
 * presented to an RS256 verifier (the classic algorithm-confusion attack), is rejected before any claim
 * is read.
 */
@Service
public class JwtService {

    private static final Logger log = LoggerFactory.getLogger(JwtService.class);

    private static final String CLAIM_SESSION_ID = "sid";
    private static final String CLAIM_AUTH_METHODS = "amr";
    private static final JOSEObjectType TOKEN_TYPE = new JOSEObjectType("at+jwt");

    private final NexoraProperties.Jwt config;
    private final Clock clock;
    private final JWSAlgorithm algorithm;
    private final JWSSigner signer;
    private final JWSVerifier verifier;

    public JwtService(NexoraProperties properties, Clock clock) {
        this.config = properties.jwt();
        this.clock = clock;
        this.algorithm = JWSAlgorithm.parse(config.algorithm());

        try {
            if (config.isHmac()) {
                byte[] secret = config.secret().reveal().getBytes(StandardCharsets.UTF_8);
                if (secret.length < 32) {
                    throw new IllegalStateException(
                            "nexora.jwt.secret must be at least 32 bytes for " + config.algorithm());
                }
                this.signer = new MACSigner(secret);
                this.verifier = new MACVerifier(secret);
            } else {
                RSAPrivateKey privateKey = readPrivateKey(config.privateKeyPem());
                RSAPublicKey publicKey = readPublicKey(config.publicKeyPem());
                this.signer = new RSASSASigner(privateKey);
                this.verifier = new RSASSAVerifier(publicKey);
            }
        } catch (Exception e) {
            // Fail fast and loudly: a misconfigured signer means either no logins at all or, far worse,
            // forgeable tokens.
            throw new IllegalStateException("Failed to initialise JWT signer/verifier", e);
        }

        log.info("JwtService initialised with algorithm={} issuer={} accessTtl={}",
                config.algorithm(), config.issuer(), config.accessTokenTtl());
    }

    /**
     * Mints an access token.
     *
     * @param authMethods AMR values actually used ({@code pwd}, {@code otp}, {@code webauthn},
     *                    {@code oauth}) — this is what MFA and step-up checks read, so it must reflect
     *                    what happened rather than what the account is capable of
     */
    public IssuedToken issueAccessToken(UUID userId, UUID sessionId, Set<String> authMethods) {
        Instant now = clock.instant();
        Instant expiresAt = now.plus(config.accessTokenTtl());

        JWTClaimsSet claims = new JWTClaimsSet.Builder()
                .subject(userId.toString())
                .claim(CLAIM_SESSION_ID, sessionId.toString())
                .claim(CLAIM_AUTH_METHODS, List.copyOf(authMethods))
                .issuer(config.issuer())
                .audience(config.audience())
                .issueTime(Date.from(now))
                .expirationTime(Date.from(expiresAt))
                .jwtID(Uuid7.generate().toString())
                .build();

        SignedJWT jwt = new SignedJWT(
                new JWSHeader.Builder(algorithm).type(TOKEN_TYPE).build(), claims);

        try {
            jwt.sign(signer);
        } catch (JOSEException e) {
            throw new NexoraException(ErrorCode.INTERNAL_ERROR, "Could not issue a token.", e);
        }

        return new IssuedToken(jwt.serialize(), expiresAt,
                Duration.between(now, expiresAt).toSeconds());
    }

    /**
     * Verifies a token and returns its claims.
     *
     * <p>Returns empty for <b>every</b> failure mode rather than distinguishing them to the caller.
     * The specific reason is logged at debug; telling a client whether a token was expired, forged, or
     * from the wrong issuer hands an attacker a free oracle.
     */
    public Optional<TokenClaims> verify(String serialized) {
        if (serialized == null || serialized.isBlank()) {
            return Optional.empty();
        }

        try {
            SignedJWT jwt = SignedJWT.parse(serialized);

            // Pin the algorithm BEFORE verifying. This is the algorithm-confusion defence.
            if (!algorithm.equals(jwt.getHeader().getAlgorithm())) {
                log.debug("Token rejected: algorithm {} does not match the configured {}",
                        jwt.getHeader().getAlgorithm(), algorithm);
                return Optional.empty();
            }

            if (!jwt.verify(verifier)) {
                log.debug("Token rejected: signature verification failed");
                return Optional.empty();
            }

            JWTClaimsSet claims = jwt.getJWTClaimsSet();
            Instant now = clock.instant();

            if (claims.getExpirationTime() == null
                    || claims.getExpirationTime().toInstant().isBefore(now)) {
                log.debug("Token rejected: expired");
                return Optional.empty();
            }
            if (!config.issuer().equals(claims.getIssuer())) {
                log.debug("Token rejected: unexpected issuer");
                return Optional.empty();
            }
            if (claims.getAudience() == null || !claims.getAudience().contains(config.audience())) {
                log.debug("Token rejected: unexpected audience");
                return Optional.empty();
            }

            UUID userId = parseUuid(claims.getSubject());
            UUID sessionId = parseUuid(claims.getStringClaim(CLAIM_SESSION_ID));
            if (userId == null || sessionId == null) {
                log.debug("Token rejected: malformed subject or session id");
                return Optional.empty();
            }

            List<String> amr = claims.getStringListClaim(CLAIM_AUTH_METHODS);

            return Optional.of(new TokenClaims(
                    userId,
                    sessionId,
                    amr == null ? Set.of() : Set.copyOf(amr),
                    claims.getJWTID(),
                    claims.getIssueTime() == null ? null : claims.getIssueTime().toInstant(),
                    claims.getExpirationTime().toInstant()));

        } catch (ParseException | JOSEException e) {
            log.debug("Token rejected: {}", e.getClass().getSimpleName());
            return Optional.empty();
        }
    }

    public Duration accessTokenTtl() {
        return config.accessTokenTtl();
    }

    // ------------------------------------------------------------------ key loading

    private static RSAPrivateKey readPrivateKey(String pem) throws Exception {
        byte[] der = decodePem(pem, "PRIVATE KEY");
        return (RSAPrivateKey) KeyFactory.getInstance("RSA")
                .generatePrivate(new PKCS8EncodedKeySpec(der));
    }

    private static RSAPublicKey readPublicKey(String pem) throws Exception {
        byte[] der = decodePem(pem, "PUBLIC KEY");
        return (RSAPublicKey) KeyFactory.getInstance("RSA")
                .generatePublic(new X509EncodedKeySpec(der));
    }

    private static byte[] decodePem(String pem, String label) {
        if (pem == null || pem.isBlank()) {
            throw new IllegalStateException("Missing PEM for " + label);
        }
        String body = pem
                .replaceAll("-----BEGIN [A-Z ]+-----", "")
                .replaceAll("-----END [A-Z ]+-----", "")
                .replaceAll("\\s", "");
        return Base64.getDecoder().decode(body);
    }

    private static UUID parseUuid(String raw) {
        if (raw == null) {
            return null;
        }
        try {
            return UUID.fromString(raw);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** A freshly minted token and its lifetime, ready to return to a client. */
    public record IssuedToken(String token, Instant expiresAt, long expiresInSeconds) {
        /** Never print the token itself. */
        @Override
        public String toString() {
            return "IssuedToken[expiresAt=%s]".formatted(expiresAt);
        }
    }

    /** Verified claims. Contains no role and no permission, by design. */
    public record TokenClaims(
            UUID userId,
            UUID sessionId,
            Set<String> authMethods,
            String tokenId,
            Instant issuedAt,
            Instant expiresAt) {
    }
}
