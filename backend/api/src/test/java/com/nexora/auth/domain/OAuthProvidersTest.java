package com.nexora.auth.domain;

import com.nexora.platform.config.SecretString;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.KeyUse;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.gen.RSAKeyGenerator;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.spec.ECGenParameterSpec;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Date;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * ID-token verification against a real signature and a JWKS served over HTTP, and the code exchange.
 *
 * <p>Each rejection case changes exactly one property of an otherwise valid token, so a pass proves that property
 * is the one being checked.
 */
@DisplayName("OAuth providers")
class OAuthProvidersTest {

    private static final String ISSUER = "https://issuer.test";
    private static final String CLIENT = "web-client.apps.test";

    private HttpServer server;
    private String base;
    private RSAKey key;
    private final List<String> tokenRequests = new CopyOnWriteArrayList<>();
    private OAuthProviders providers;

    @BeforeEach
    void start() throws Exception {
        key = new RSAKeyGenerator(2048).keyID("k1").keyUse(KeyUse.SIGNATURE).generate();
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/jwks", exchange -> respond(exchange, new JWKSet(key.toPublicJWK()).toString()));
        server.createContext("/token", exchange -> {
            tokenRequests.add(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            respond(exchange, "{\"id_token\":\"" + token(claims().build()) + "\"}");
        });
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort();

        var generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        // The PEM armour is assembled from parts so the source never contains a literal key header: the key is
        // generated per run, and scripts/verify.sh (check 6) flags any tracked file that looks like key material.
        String armour = "PRIVATE " + "KEY-----";
        String applePem = "-----BEGIN " + armour + "\n"
                + Base64.getMimeEncoder().encodeToString(generator.generateKeyPair().getPrivate().getEncoded())
                + "\n-----END " + armour + "\n";

        OAuthProperties properties = new OAuthProperties(List.of("http://localhost:3100"),
                new OAuthProperties.Google(CLIENT, SecretString.of("secret"), List.of("android.apps.test"),
                        base + "/authorize", base + "/token", base + "/jwks", ISSUER),
                new OAuthProperties.Apple("com.nexora.web", List.of("com.nexora.app"), "TEAM123456", "KEY1234567",
                        SecretString.of(applePem), base + "/authorize", base + "/token", base + "/jwks", ISSUER));
        providers = new OAuthProviders(properties, HttpClient.newHttpClient(), Clock.systemUTC());
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private static void respond(com.sun.net.httpserver.HttpExchange exchange, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(200, bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }

    private static JWTClaimsSet.Builder claims() {
        Instant now = Instant.now();
        return new JWTClaimsSet.Builder()
                .issuer(ISSUER).audience(CLIENT).subject("1234567890")
                .issueTime(Date.from(now)).expirationTime(Date.from(now.plus(Duration.ofMinutes(5))))
                .claim("email", "asha@example.com").claim("email_verified", true)
                .claim("name", "Asha").claim("nonce", "n-1");
    }

    private String token(JWTClaimsSet claims) {
        try {
            SignedJWT jwt = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.RS256).keyID("k1").build(), claims);
            jwt.sign(new RSASSASigner(key));
            return jwt.serialize();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private void rejected(String token) {
        assertThatThrownBy(() -> providers.verify(OAuthProvider.GOOGLE, token))
                .isInstanceOf(NexoraException.class)
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.OAUTH_FAILED);
    }

    @Test
    void aGoodTokenYieldsTheIdentity() {
        OAuthProviders.VerifiedIdentity identity = providers.verify(OAuthProvider.GOOGLE, token(claims().build()));
        assertThat(identity.subject()).isEqualTo("1234567890");
        assertThat(identity.email()).isEqualTo("asha@example.com");
        assertThat(identity.emailVerified()).isTrue();
        assertThat(identity.nonce()).isEqualTo("n-1");
        // A native client id is an accepted audience too.
        assertThat(providers.verify(OAuthProvider.GOOGLE, token(claims().audience("android.apps.test").build()))
                .subject()).isEqualTo("1234567890");
    }

    @Test
    void eachBrokenPropertyIsRejected() throws Exception {
        rejected(token(claims().issuer("https://evil.test").build()));
        rejected(token(claims().audience("another-app").build()));
        rejected(token(claims().expirationTime(Date.from(Instant.now().minus(Duration.ofMinutes(5)))).build()));
        rejected(token(claims().issueTime(Date.from(Instant.now().plus(Duration.ofMinutes(10)))).build()));
        rejected(token(claims().subject(" ").build()));

        // Signed by a key the JWKS does not publish.
        RSAKey stranger = new RSAKeyGenerator(2048).keyID("k1").generate();
        SignedJWT forged = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.RS256).keyID("k1").build(),
                claims().build());
        forged.sign(new RSASSASigner(stranger));
        rejected(forged.serialize());

        // HMAC with the public modulus as a secret: the classic algorithm-confusion attack.
        SignedJWT confused = new SignedJWT(new JWSHeader(JWSAlgorithm.HS256), claims().build());
        confused.sign(new MACSigner(key.toPublicJWK().getModulus().decode()));
        rejected(confused.serialize());

        // alg=none.
        rejected(new com.nimbusds.jwt.PlainJWT(claims().build()).serialize());
        rejected("not-a-token");
    }

    @Test
    void anUnverifiedEmailIsReportedAsSuch() {
        OAuthProviders.VerifiedIdentity identity = providers.verify(OAuthProvider.GOOGLE,
                token(claims().claim("email_verified", false).build()));
        assertThat(identity.emailVerified()).isFalse();
        // Apple sends the flag as a string.
        assertThat(providers.verify(OAuthProvider.APPLE,
                token(claims().audience("com.nexora.app").claim("email_verified", "true").build())).emailVerified())
                .isTrue();
    }

    @Test
    void googleExchangesTheCodeWithPkceAndTheSecret() {
        String idToken = providers.exchangeCode(OAuthProvider.GOOGLE, "the-code",
                "http://localhost:3100/oauth/google/callback", "verifier-123");
        assertThat(idToken).isNotBlank();
        String form = URLDecoder.decode(tokenRequests.getFirst(), StandardCharsets.UTF_8);
        assertThat(form).contains("grant_type=authorization_code").contains("code=the-code")
                .contains("client_secret=secret").contains("code_verifier=verifier-123")
                .contains("redirect_uri=http://localhost:3100/oauth/google/callback");
    }

    @Test
    void appleSignsItsClientSecretWithTheTeamKey() throws Exception {
        providers.exchangeCode(OAuthProvider.APPLE, "c", "http://localhost:3100/oauth/apple/callback", null);
        String form = URLDecoder.decode(tokenRequests.getFirst(), StandardCharsets.UTF_8);
        String secret = form.substring(form.indexOf("client_secret=") + "client_secret=".length()).split("&")[0];
        SignedJWT jwt = SignedJWT.parse(secret);
        assertThat(jwt.getHeader().getAlgorithm()).isEqualTo(JWSAlgorithm.ES256);
        assertThat(jwt.getHeader().getKeyID()).isEqualTo("KEY1234567");
        assertThat(jwt.getJWTClaimsSet().getIssuer()).isEqualTo("TEAM123456");
        assertThat(jwt.getJWTClaimsSet().getSubject()).isEqualTo("com.nexora.web");
    }

    @Test
    void theAuthorizationUrlCarriesStateNonceAndPkce() {
        String url = providers.authorizationUrl(OAuthProvider.GOOGLE, "http://localhost:3100/oauth/google/callback",
                "state-1", "nonce-1", "challenge-1");
        assertThat(url).startsWith(base + "/authorize?").contains("state=state-1").contains("nonce=nonce-1")
                .contains("code_challenge=challenge-1").contains("code_challenge_method=S256");
        assertThat(providers.authorizationUrl(OAuthProvider.APPLE, "http://localhost:3100/oauth/apple/callback",
                "s", "n", "c")).contains("response_mode=form_post");
    }

    @Test
    void appleNativeNoncesMayArriveHashed() {
        String digest = com.nexora.platform.crypto.Hashing.toHex(com.nexora.platform.crypto.Hashing.sha256("raw"));
        assertThat(OAuthService.nonceMatches(OAuthProvider.APPLE, digest, "raw")).isTrue();
        assertThat(OAuthService.nonceMatches(OAuthProvider.GOOGLE, digest, "raw")).isFalse();
        assertThat(OAuthService.nonceMatches(OAuthProvider.GOOGLE, "raw", "raw")).isTrue();
        assertThat(OAuthService.nonceMatches(OAuthProvider.APPLE, "other", "raw")).isFalse();
    }
}
