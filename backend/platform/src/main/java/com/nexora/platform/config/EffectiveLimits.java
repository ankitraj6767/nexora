package com.nexora.platform.config;

import com.nexora.platform.ratelimit.RateLimitPolicy;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * {@link NexoraProperties.Limits} with runtime overrides applied — the object consumers should read limits from.
 *
 * <p>{@code NexoraProperties} is bound once at startup and is immutable, which is right for secrets and wrong for
 * the handful of operational numbers an on-call engineer needs to move during an incident (an upload ceiling while
 * storage is filling, a story lifetime during an event). Rather than make the properties mutable, consumers ask this
 * component for {@link #current()} at the point of use, and it returns a copy with any in-bounds override from
 * {@link RuntimeSettings} applied. {@code GET /api/v1/meta/config} reads the same object, so what a client is told
 * and what the server enforces cannot diverge.
 *
 * <p>The copy is cached against {@link RuntimeSettings#version()}, so the steady-state cost of a read is one
 * volatile load and a long comparison.
 *
 * <p>Also the platform's {@link RuntimeSettingContributor}: it declares the {@code limits.*} keys and one
 * {@code ratelimit.<policy>.capacity} key per {@link RateLimitPolicy} constant, with the bounds described on
 * {@link #rateLimitDefinitions()}.
 */
@Component
public class EffectiveLimits implements RuntimeSettingContributor {

    public static final String POST_BODY_MAX_CHARS = "limits.post-body-max-chars";
    public static final String COMMENT_BODY_MAX_CHARS = "limits.comment-body-max-chars";
    public static final String MESSAGE_BODY_MAX_CHARS = "limits.message-body-max-chars";
    public static final String MEDIA_PER_POST_MAX = "limits.media-per-post-max";
    public static final String MAX_IMAGE_BYTES = "limits.max-image-bytes";
    public static final String MAX_VIDEO_BYTES = "limits.max-video-bytes";
    public static final String MAX_VIDEO_SECONDS = "limits.max-video-seconds";
    public static final String STORY_DURATION = "limits.story-duration";
    public static final String POST_EDIT_WINDOW = "limits.post-edit-window";
    public static final String COMMENT_EDIT_WINDOW = "limits.comment-edit-window";

    private final NexoraProperties.Limits base;
    private final ObjectProvider<RuntimeSettings> settings;

    private volatile Snapshot snapshot;

    public EffectiveLimits(NexoraProperties properties, ObjectProvider<RuntimeSettings> settings) {
        this.base = properties.limits();
        this.settings = settings;
    }

    /** The limits in effect right now. Never null; the configured values when no override applies. */
    public NexoraProperties.Limits current() {
        RuntimeSettings source = settings();
        long version = source.version();
        Snapshot cached = snapshot;
        if (cached != null && cached.version == version) {
            return cached.limits;
        }
        NexoraProperties.Limits built = apply(source);
        snapshot = new Snapshot(version, built);
        return built;
    }

    /** The configured, un-overridden limits. For the staff screen's "default" column. */
    public NexoraProperties.Limits configured() {
        return base;
    }

    private RuntimeSettings settings() {
        RuntimeSettings source = settings.getIfAvailable();
        return source == null ? RuntimeSettings.NONE : source;
    }

    private NexoraProperties.Limits apply(RuntimeSettings s) {
        return new NexoraProperties.Limits(
                (int) s.intValue(POST_BODY_MAX_CHARS, base.postBodyMaxChars()),
                (int) s.intValue(COMMENT_BODY_MAX_CHARS, base.commentBodyMaxChars()),
                (int) s.intValue(MESSAGE_BODY_MAX_CHARS, base.messageBodyMaxChars()),
                base.bioMaxChars(),
                base.displayNameMaxChars(),
                base.altTextMaxChars(),
                (int) s.intValue(MEDIA_PER_POST_MAX, base.mediaPerPostMax()),
                base.pollOptionsMax(),
                base.commentMaxDepth(),
                base.pageSizeDefault(),
                base.pageSizeMax(),
                s.durationValue(POST_EDIT_WINDOW, base.postEditWindow()),
                s.durationValue(COMMENT_EDIT_WINDOW, base.commentEditWindow()),
                base.messageDeleteWindow(),
                s.durationValue(STORY_DURATION, base.storyDuration()),
                s.intValue(MAX_IMAGE_BYTES, base.maxImageBytes()),
                s.intValue(MAX_VIDEO_BYTES, base.maxVideoBytes()),
                (int) s.intValue(MAX_VIDEO_SECONDS, base.maxVideoSeconds()),
                base.maxExportArchiveBytes(),
                base.allowedImageTypes(),
                base.allowedVideoTypes());
    }

    /**
     * The limit keys and their hard bounds.
     *
     * <p>Each bound is chosen so that the extreme is still a working product rather than a disabled one: a post can
     * be made shorter but not shorter than a sentence, an upload ceiling cannot be raised past what a single request
     * body should carry, and a story cannot be made to outlive the two-day ceiling the "ephemeral" promise rests on.
     * Lower bounds exist too — a zero upload ceiling is an outage somebody typed.
     */
    @Override
    public List<RuntimeSettingDefinition> runtimeSettings() {
        List<RuntimeSettingDefinition> all = new ArrayList<>(List.of(
                RuntimeSettingDefinition.integer(POST_BODY_MAX_CHARS, 100, 20_000, base.postBodyMaxChars(),
                        "Longest post body, in characters."),
                RuntimeSettingDefinition.integer(COMMENT_BODY_MAX_CHARS, 50, 10_000, base.commentBodyMaxChars(),
                        "Longest comment, in characters."),
                RuntimeSettingDefinition.integer(MESSAGE_BODY_MAX_CHARS, 100, 10_000, base.messageBodyMaxChars(),
                        "Longest message, in characters."),
                RuntimeSettingDefinition.integer(MEDIA_PER_POST_MAX, 1, 20, base.mediaPerPostMax(),
                        "Most photos/videos on one post."),
                RuntimeSettingDefinition.integer(MAX_IMAGE_BYTES, 1_048_576, 104_857_600, base.maxImageBytes(),
                        "Largest image upload, in bytes (1 MiB .. 100 MiB)."),
                RuntimeSettingDefinition.integer(MAX_VIDEO_BYTES, 10_485_760, 4_294_967_296L, base.maxVideoBytes(),
                        "Largest video upload, in bytes (10 MiB .. 4 GiB)."),
                RuntimeSettingDefinition.integer(MAX_VIDEO_SECONDS, 5, 3_600, base.maxVideoSeconds(),
                        "Longest video, in seconds."),
                RuntimeSettingDefinition.duration(STORY_DURATION, Duration.ofHours(1), Duration.ofHours(48),
                        base.storyDuration(), "How long a story stays up (PT1H .. PT48H)."),
                RuntimeSettingDefinition.duration(POST_EDIT_WINDOW, Duration.ofMinutes(5), Duration.ofDays(7),
                        base.postEditWindow(), "How long after publishing a post can be edited."),
                RuntimeSettingDefinition.duration(COMMENT_EDIT_WINDOW, Duration.ofMinutes(1), Duration.ofHours(24),
                        base.commentEditWindow(), "How long after posting a comment can be edited.")));
        all.addAll(rateLimitDefinitions());
        return List.copyOf(all);
    }

    /** The override key for a policy's capacity. */
    public static String rateLimitKey(RateLimitPolicy policy) {
        return "ratelimit." + policy.name() + ".capacity";
    }

    /**
     * One capacity key per rate-limit policy.
     *
     * <p>Bounds, and why they differ by fail mode:
     * <ul>
     *   <li>The floor is 1 for every policy. {@code RateLimitPolicy.withCapacity} already refuses zero, and a runtime
     *       override must not be the one way to switch a limiter off — that needs a kill switch and an incident.</li>
     *   <li>{@code OPEN} (product) policies may go to 10× baseline, the ceiling {@code withCapacity} enforces.</li>
     *   <li>{@code CLOSED} (security) policies — login, OTP, SMS, signup, password reset — may go to at most 2×
     *       baseline. Those limits are what make credential stuffing and SMS pumping uneconomic, and "raise it tenfold
     *       during an incident" is exactly how they get disabled in practice.</li>
     * </ul>
     */
    public static List<RuntimeSettingDefinition> rateLimitDefinitions() {
        List<RuntimeSettingDefinition> out = new ArrayList<>();
        for (RateLimitPolicy policy : allPolicies()) {
            long ceiling = policy.failMode() == RateLimitPolicy.FailMode.CLOSED
                    ? policy.baseline() * 2
                    : policy.baseline() * 10;
            out.add(RuntimeSettingDefinition.rateLimit(rateLimitKey(policy), 1, ceiling, policy.baseline(),
                    "Budget of the %s limiter per %s (%s)."
                            .formatted(policy.name(), policy.window(), policy.failMode())));
        }
        return out;
    }

    /** Every {@code public static final RateLimitPolicy} constant, sorted by name. */
    public static List<RateLimitPolicy> allPolicies() {
        // Keyed by name: two constants sharing a bucket name share a Redis key, so they are one limiter and get
        // one override. The first declared wins, which is the one the name was coined for.
        java.util.Map<String, RateLimitPolicy> byName = new java.util.LinkedHashMap<>();
        for (Field field : RateLimitPolicy.class.getDeclaredFields()) {
            int mods = field.getModifiers();
            if (Modifier.isStatic(mods) && Modifier.isPublic(mods) && field.getType() == RateLimitPolicy.class) {
                try {
                    RateLimitPolicy policy = (RateLimitPolicy) field.get(null);
                    byName.putIfAbsent(policy.name(), policy);
                } catch (IllegalAccessException impossible) {
                    throw new IllegalStateException(impossible);
                }
            }
        }
        List<RateLimitPolicy> policies = new ArrayList<>(byName.values());
        policies.sort(Comparator.comparing(RateLimitPolicy::name));
        return List.copyOf(policies);
    }

    private record Snapshot(long version, NexoraProperties.Limits limits) {
    }
}
