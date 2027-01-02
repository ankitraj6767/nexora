package com.nexora.meta;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.security.PermitAnonymous;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Metadata every client needs before, or independently of, signing in.
 *
 * <p>The interesting one is {@code /meta/status}. Most products let a client discover an outage by
 * timing out and then guess at a message. That produces the worst version of a degradation: a spinner,
 * a vague "something went wrong", and a user who assumes their own connection is broken. Publishing
 * what is actually degraded lets a client say something true — "search is unavailable right now,
 * everything else is working" — which is the honesty commitment in
 * {@code docs/product/PRD.md} P5 expressed as an endpoint.
 *
 * <h2>Why this is {@code com.nexora.meta} and not {@code com.nexora.platform.meta}</h2>
 * It used to be the latter, which was wrong in a way that only showed up when a second deployable
 * appeared. {@code PlatformConfiguration} component-scans {@code com.nexora.platform} with no exclusions,
 * because every deployable imports it to get the shared kernel. A controller sitting in that package is
 * therefore registered in <em>every</em> process that imports the kernel — so the realtime gateway, whose
 * whole promise is that it serves {@code /ws} and nothing else, served three API routes. It did so despite
 * an explicit {@code @Controller} exclusion on its own component scan, because the leak came through the
 * kernel's scan rather than its own.
 *
 * <p>Moving it to a module package of its own is the fix, and the general rule it illustrates is worth
 * stating: {@code com.nexora.platform} is the shared kernel, and a shared kernel contains no HTTP
 * handlers. {@code scripts/smoke-realtime.sh} asserts this route returns {@code 404} on the gateway's port,
 * so the regression cannot come back quietly.
 */
@RestController
@RequestMapping("/api/v1/meta")
public class MetaController {

    private final NexoraProperties properties;
    private final JdbcTemplate jdbc;
    private final StringRedisTemplate redis;
    private final Clock clock;
    private final org.springframework.beans.factory.ObjectProvider<com.nexora.platform.outbound.SmsSender> sms;
    private final org.springframework.beans.factory.ObjectProvider<com.nexora.auth.api.SignInMethods> signIn;
    private final org.springframework.beans.factory.ObjectProvider<com.nexora.media.domain.VideoTranscoder> video;
    private final org.springframework.beans.factory.ObjectProvider<com.nexora.media.domain.GifService> gifs;
    private final org.springframework.beans.factory.ObjectProvider<
            com.nexora.translation.domain.TranslationService> translation;
    /** Search's in-process health indicator; absent in a process without the search module. */
    private final org.springframework.beans.factory.ObjectProvider<com.nexora.search.api.SearchAvailability> search;

    private final com.nexora.media.api.AttachmentLimits attachments;

    private final com.nexora.platform.config.EffectiveLimits effectiveLimits;
    private final KeyedMessageReplayCapability keyedMessageReplay;
    private final com.nexora.posts.api.KeyedTextPostCreateCapability keyedTextPostCreate;
    private final com.nexora.moderation.api.CommunityQuarantineCapability communityQuarantine;
    private final com.nexora.comments.api.CommentGifCapability commentGifs;
    private final com.nexora.feed.api.RankedHomeContinuationCapability rankedHomeContinuation;
    private final com.nexora.search.api.PeopleSearchContinuationCapability peopleSearchContinuation;

    public MetaController(com.nexora.platform.config.EffectiveLimits effectiveLimits,
                          NexoraProperties properties,
                          JdbcTemplate jdbc,
                          StringRedisTemplate redis,
                          Clock clock,
                          org.springframework.beans.factory.ObjectProvider<com.nexora.platform.outbound.SmsSender> sms,
                          org.springframework.beans.factory.ObjectProvider<com.nexora.auth.api.SignInMethods> signIn,
                          org.springframework.beans.factory.ObjectProvider<com.nexora.media.domain.VideoTranscoder> video,
                          com.nexora.media.api.AttachmentLimits attachments,
                          org.springframework.beans.factory.ObjectProvider<com.nexora.media.domain.GifService> gifs,
                          org.springframework.beans.factory.ObjectProvider<
                                  com.nexora.search.api.SearchAvailability> search,
                          org.springframework.beans.factory.ObjectProvider<
                                  com.nexora.translation.domain.TranslationService> translation,
                          KeyedMessageReplayCapability keyedMessageReplay,
                          com.nexora.posts.api.KeyedTextPostCreateCapability keyedTextPostCreate,
                          com.nexora.moderation.api.CommunityQuarantineCapability communityQuarantine,
                          com.nexora.comments.api.CommentGifCapability commentGifs,
                          com.nexora.feed.api.RankedHomeContinuationCapability rankedHomeContinuation,
                          com.nexora.search.api.PeopleSearchContinuationCapability peopleSearchContinuation) {
        this.search = search;
        this.gifs = gifs;
        this.translation = translation;
        this.keyedMessageReplay = keyedMessageReplay;
        this.keyedTextPostCreate = keyedTextPostCreate;
        this.communityQuarantine = communityQuarantine;
        this.commentGifs = commentGifs;
        this.rankedHomeContinuation = rankedHomeContinuation;
        this.peopleSearchContinuation = peopleSearchContinuation;
        this.effectiveLimits = effectiveLimits;
        this.attachments = attachments;
        this.properties = properties;
        this.jdbc = jdbc;
        this.redis = redis;
        this.clock = clock;
        this.sms = sms;
        this.signIn = signIn;
        this.video = video;
    }

    /**
     * Honest degradation state.
     *
     * <p>Deliberately probes dependencies rather than reporting a cached health value: a client asking
     * "what is broken right now" deserves an answer about now. The probes are cheap and this endpoint
     * is not on any hot path.
     *
     * <p>Note the asymmetry — Redis being down is reported as a <em>degradation</em>, not as
     * unavailability, because by design it costs latency and not correctness ({@code adr/0003}).
     */
    @GetMapping("/status")
    @PermitAnonymous(reason = "Clients must be able to learn what is degraded without a session, "
            + "including when authentication itself is the thing that is degraded")
    public ResponseEntity<StatusResponse> status() {
        List<String> degraded = new ArrayList<>();
        boolean readOnly = false;

        boolean databaseWritable = true;
        try {
            jdbc.queryForObject("SELECT 1", Integer.class);
        } catch (RuntimeException e) {
            databaseWritable = false;
            readOnly = true;
            degraded.add("database");
        }

        try {
            redis.hasKey("nexora:v1:healthprobe");
        } catch (RuntimeException e) {
            // Caches miss through to PostgreSQL, presence reports everyone offline, and the
            // security-critical limiters fail closed. Worth telling a client about, because
            // sign-in may be briefly unavailable.
            degraded.add("cache");
        }

        // Not a probe: search's own queries on this instance have mostly been failing over the last minute
        // (SearchHealth). A client can then say "search is unavailable, everything else is working" (RB-33).
        com.nexora.search.api.SearchAvailability searchHealth = search.getIfAvailable();
        if (searchHealth != null && searchHealth.degraded()) {
            degraded.add("search");
        }

        return ResponseEntity.ok(new StatusResponse(
                readOnly,
                List.copyOf(degraded),
                databaseWritable,
                clock.instant().toString()));
    }

    /**
     * Per-platform version floors.
     *
     * <p>Anonymous and excluded from the authentication filter, because a client below the floor must
     * be able to learn that it is below the floor. An endpoint that required a valid session to
     * discover "you need to upgrade" would leave stale installs with no path forward.
     */
    @GetMapping("/minimum-versions")
    @PermitAnonymous(reason = "A stale client must be able to discover that it needs to upgrade")
    public ResponseEntity<Map<String, MinimumVersion>> minimumVersions() {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT platform, minimum_supported, forced_update_below, upgrade_url
                  FROM featureflags_min_version
                """);

        Map<String, MinimumVersion> result = new java.util.LinkedHashMap<>();
        for (Map<String, Object> row : rows) {
            result.put((String) row.get("platform"), new MinimumVersion(
                    (String) row.get("minimum_supported"),
                    (String) row.get("forced_update_below"),
                    (String) row.get("upgrade_url")));
        }
        return ResponseEntity.ok(result);
    }

    /**
     * Product limits the clients enforce for a fast, local failure.
     *
     * <p>Served from configuration so a limit change reaches clients without an app release. The
     * clients use these to fail early and show a counter; the server re-validates everything, because
     * a client-side limit is a courtesy and never a control.
     */
    @GetMapping("/config")
    @PermitAnonymous(reason = "Product limits are needed to render the composer before sign-in "
            + "completes, and none of them are sensitive")
    public ResponseEntity<ClientConfig> config() {
        // With runtime overrides applied, so what a client is told is what the server enforces.
        NexoraProperties.Limits limits = effectiveLimits.current();
        return ResponseEntity.ok(new ClientConfig(
                properties.branding().productName(),
                limits.postBodyMaxChars(),
                limits.commentBodyMaxChars(),
                limits.messageBodyMaxChars(),
                limits.bioMaxChars(),
                limits.displayNameMaxChars(),
                limits.altTextMaxChars(),
                limits.mediaPerPostMax(),
                limits.pollOptionsMax(),
                limits.commentMaxDepth(),
                limits.pageSizeDefault(),
                limits.pageSizeMax(),
                limits.maxImageBytes(),
                limits.maxVideoBytes(),
                limits.maxVideoSeconds(),
                limits.allowedImageTypes(),
                limits.allowedVideoTypes(),
                limits.postEditWindow().toSeconds(),
                limits.commentEditWindow().toSeconds(),
                limits.messageDeleteWindow().toSeconds(),
                limits.storyDuration().toSeconds(),
                List.of("en", "hi"),
                // Stated as data so no client has to hardcode it, and so the absence of E2EE is
                // discoverable rather than assumed. See PRIVACY_MODEL.md#messaging.
                new Capabilities(false, false, false, phoneSignIn(),
                        signInWith(com.nexora.auth.api.SignInMethods::googleSignIn),
                        signInWith(com.nexora.auth.api.SignInMethods::appleSignIn),
                        videoUpload(),
                        // The same derivation GET /auth/mfa reports as webauthnAvailable, so the passkey
                        // button a client draws before sign-in and the one it draws in MFA settings agree.
                        properties.webauthn() != null && properties.webauthn().configured(),
                        gifSearch() != null,
                        // Passwordless sign-in runs on the same ceremony configuration; a separate flag so a
                        // client can tell a server that has POST /auth/webauthn/login from one that predates it.
                        properties.webauthn() != null && properties.webauthn().configured(),
                        translationProvider() != null, keyedMessageReplay.available(),
                        keyedTextPostCreate.available(), communityQuarantine.available(), commentGifs.available(),
                        rankedHomeContinuation.available(), peopleSearchContinuation.available()),
                new AttachmentConfig(
                        attachments.maxPerMessage(),
                        attachments.allowedAudioTypes(),
                        attachments.allowedDocumentTypes(),
                        attachments.maxAudioBytes(),
                        attachments.maxDocumentBytes(),
                        attachments.maxAudioSeconds()),
                gifSearch(),
                translationProvider()));
    }

    /** The machine-translation provider's name, or null when translation is off. */
    private String translationProvider() {
        com.nexora.translation.domain.TranslationService service = translation.getIfAvailable();
        return service != null && service.available() ? service.providerName() : null;
    }

    /** The configured GIF provider's name ({@code tenor} / {@code giphy}), or null when GIF search is off. */
    private String gifSearch() {
        com.nexora.media.domain.GifService service = gifs.getIfAvailable();
        return service != null && service.available() ? service.providerName() : null;
    }

    private boolean phoneSignIn() {
        com.nexora.platform.outbound.SmsSender sender = sms.getIfAvailable();
        return sender != null && sender.available();
    }

    private boolean videoUpload() {
        com.nexora.media.domain.VideoTranscoder transcoder = video.getIfAvailable();
        return transcoder != null && transcoder.available();
    }

    private boolean signInWith(java.util.function.Predicate<com.nexora.auth.api.SignInMethods> method) {
        com.nexora.auth.api.SignInMethods methods = signIn.getIfAvailable();
        return methods != null && method.test(methods);
    }

    /** The configurable reaction set, so adding one is a row rather than a client release. */
    @GetMapping("/reaction-types")
    @PermitAnonymous(reason = "Needed to render any post; not sensitive")
    public ResponseEntity<List<ReactionType>> reactionTypes() {
        List<ReactionType> types = jdbc.query("""
                SELECT key, icon_key, sort_order
                  FROM reactions_type
                 WHERE is_active = true
                 ORDER BY sort_order
                """, (rs, rowNum) -> new ReactionType(
                rs.getString("key"),
                rs.getString("icon_key"),
                rs.getInt("sort_order")));
        return ResponseEntity.ok(types);
    }

    /**
     * The feeling catalogue a post may carry, in picker order.
     *
     * <p>Served from {@link com.nexora.posts.api.Feeling}, which is also what {@code POST /posts} validates
     * against, so the two cannot disagree. Clients render their own localised label per key; {@code emoji} is a
     * default glyph for clients without their own artwork.
     */
    @GetMapping("/feelings")
    @PermitAnonymous(reason = "A static product catalogue needed to render any post that carries a feeling; "
            + "it contains no user data")
    public ResponseEntity<List<FeelingOption>> feelings() {
        com.nexora.posts.api.Feeling[] all = com.nexora.posts.api.Feeling.values();
        List<FeelingOption> options = new java.util.ArrayList<>(all.length);
        for (int index = 0; index < all.length; index++) {
            options.add(new FeelingOption(all[index].name(), all[index].emoji(), all[index].group().name(),
                    (index + 1) * 10));
        }
        return ResponseEntity.ok(List.copyOf(options));
    }

    // ------------------------------------------------------------------ responses

    /**
     * @param key       what {@code POST /posts} accepts as {@code feeling}, and what {@code PostView.feeling} holds
     * @param group     {@code POSITIVE} | {@code CALM} | {@code LOW}, for a grouped picker
     * @param sortOrder ascending display order
     */
    public record FeelingOption(String key, String emoji, String group, int sortOrder) {
    }

    public record StatusResponse(boolean readOnly,
                                 List<String> degraded,
                                 boolean databaseWritable,
                                 String serverTime) {
    }

    public record MinimumVersion(String minimumSupported,
                                 String forcedUpdateBelow,
                                 String upgradeUrl) {
    }

    public record ClientConfig(String productName,
                               int postBodyMaxChars,
                               int commentBodyMaxChars,
                               int messageBodyMaxChars,
                               int bioMaxChars,
                               int displayNameMaxChars,
                               int altTextMaxChars,
                               int mediaPerPostMax,
                               int pollOptionsMax,
                               int commentMaxDepth,
                               int pageSizeDefault,
                               int pageSizeMax,
                               long maxImageBytes,
                               long maxVideoBytes,
                               int maxVideoSeconds,
                               List<String> allowedImageTypes,
                               List<String> allowedVideoTypes,
                               long postEditWindowSeconds,
                               long commentEditWindowSeconds,
                               long messageDeleteWindowSeconds,
                               long storyDurationSeconds,
                               List<String> supportedLocales,
                               Capabilities capabilities,
                               AttachmentConfig attachments,
                               /*
                                * The GIF search provider, "tenor" or "giphy", so the picker can show the attribution
                                * the provider requires; null when capabilities.gifSearch is false. Additive.
                                */
                               String gifProvider,
                               /*
                                * The machine-translation provider, "libretranslate", "deepl" or "google", for the
                                * "Translated by" label; null when capabilities.translation is false. Additive.
                                */
                               String translationProvider) {
    }

    /**
     * Message attachments beyond photos and video.
     *
     * @param maxPerMessage       most photos/videos/GIFs one message may carry; a voice note or a document always
     *                            travels alone
     * @param allowedAudioTypes   voice notes, e.g. {@code audio/webm} from a browser recorder
     * @param allowedDocumentTypes documents a message may carry
     * @param maxAudioSeconds     enforced when the server can measure the file; a longer note is rejected
     */
    public record AttachmentConfig(int maxPerMessage,
                                   List<String> allowedAudioTypes,
                                   List<String> allowedDocumentTypes,
                                   long maxAudioBytes,
                                   long maxDocumentBytes,
                                   int maxAudioSeconds) {
    }

    /**
     * What the platform can and cannot do, stated as data.
     *
     * <p>The first three are {@code false} and that is the honest answer today. A client reads this rather
     * than assuming, and a UI that would imply any of them can be gated on it instead of on a comment
     * nobody reads.
     *
     * @param phoneSignIn whether this deployment can text codes, and so offers phone numbers and signing in
     *                    with one. False with {@code NEXORA_SMS_PROVIDER=disabled}
     * @param googleSignIn whether "Continue with Google" works here — true exactly when its credentials are set
     * @param appleSignIn  the same for Apple
     * @param videoUpload  whether video uploads are accepted (a transcoder is installed). {@code allowedVideoTypes}
     *                     lists what would be accepted; this says whether anything is
     * @param webauthn     whether passkey / security-key ceremonies can run here: true exactly when
     *                     {@code nexora.webauthn} has an RP id and at least one origin
     *                     ({@code NexoraProperties.Webauthn#configured()}). Additive; older clients ignore it
     * @param gifSearch    whether the GIF picker can search a provider ({@code nexora.gif.provider} with its key
     *                     set). False means the picker offers file upload only. Additive
     * @param passkeySignIn whether "Sign in with a passkey" (a discoverable credential, no password first —
     *                     {@code POST /auth/webauthn/login/options} and {@code /login}) works here. The same
     *                     derivation as {@code webauthn}, published separately so a client never offers the button
     *                     against a server that only knows passkeys as a second factor. Additive
     * @param translation  whether "See translation" works here ({@code nexora.translation.provider} with what it needs
     *                     configured). False means clients offer no translation at all. Additive
     * @param keyedMessageReplay whether a previously submitted, immutable clientId/payload may be explicitly
     *                     replayed against this fully upgraded deployment. Default false; requires operator
     *                     opt-in and verified receipt schema at startup. Absent/false means review only.
     */
    public record Capabilities(boolean endToEndEncryptedMessaging,
                               boolean automatedContentClassification,
                               boolean verifiedAgeAssurance,
                               boolean phoneSignIn,
                               boolean googleSignIn,
                               boolean appleSignIn,
                               boolean videoUpload,
                               boolean webauthn,
                               boolean gifSearch,
                               boolean passkeySignIn,
                               boolean translation,
                               boolean keyedMessageReplay,
                               boolean keyedTextPostCreate,
                               boolean communityQuarantine,
                               boolean gifComments,
                               boolean rankedHomeContinuation,
                               boolean peopleSearchContinuation) {
    }

    public record ReactionType(String key, String iconKey, int sortOrder) {
    }
}
