package com.nexora.media.domain;

import com.nexora.media.infrastructure.MediaAssetRepository;
import com.nexora.media.infrastructure.MediaVariantRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.storage.ObjectStoragePort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * HLS playback without making the media bucket public.
 *
 * <h2>The problem</h2>
 * A presigned S3 URL covers exactly one object, and an HLS playlist refers to its segments by relative name — so a
 * presigned playlist would lead the player to unsigned segment URLs, which a private bucket refuses. Making the video
 * prefix public would make every video watchable by anyone holding a link forever, which defeats the privacy gate
 * that runs when a post is rendered.
 *
 * <h2>The shape</h2>
 * The rendition URLs a viewer receives (after the gate) are this API's, signed with a server HMAC and a short expiry:
 * a master playlist, and one media playlist per rung. Serving a rung playlist rewrites each segment name into another
 * signed API URL, and a segment URL answers with a redirect to a freshly presigned object URL. Two consequences:
 * <ul>
 *   <li>A viewer who loses access (a block, a deleted post) loses it on their next render, like images.</li>
 *   <li>A long video keeps playing: segment links last for the video's duration plus an hour, and each redirect mints
 *       a new short-lived object URL at the moment the segment is fetched — the 15-minute presign ceiling never
 *       cuts playback off mid-film.</li>
 * </ul>
 * The signature binds the asset, the path and the expiry, so a link cannot be edited to reach another asset or rung.
 */
@Service
public class HlsService {

    public static final String PLAYLIST_TYPE = "application/vnd.apple.mpegurl";
    private static final Pattern SEGMENT = Pattern.compile("^seg_\\d{4}\\.ts$");
    private static final Duration SEGMENT_GRACE = Duration.ofHours(1);
    private static final int MAX_PLAYLIST_BYTES = 1_000_000;

    private final MediaAssetRepository assets;
    private final MediaVariantRepository variants;
    private final ObjectStoragePort storage;
    private final NexoraProperties.Storage storageConfig;
    private final String apiBaseUrl;
    private final String key;
    private final Clock clock;

    /** Rung playlists are immutable once written, so they are cached by storage key (small, bounded). */
    private final Map<String, String> playlistCache = java.util.Collections.synchronizedMap(
            new LinkedHashMap<>(64, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, String> eldest) {
                    return size() > 500;
                }
            });

    public HlsService(MediaAssetRepository assets, MediaVariantRepository variants, ObjectStoragePort storage,
                      NexoraProperties properties, Clock clock) {
        this.assets = assets;
        this.variants = variants;
        this.storage = storage;
        this.storageConfig = properties.storage();
        this.apiBaseUrl = properties.branding().apiBaseUrl().replaceAll("/+$", "");
        // Domain-separated from every other use of the key.
        this.key = "nexora-hls-v1:" + properties.secrets().dataEncryptionKey().reveal();
        this.clock = clock;
    }

    // ------------------------------------------------------------------ URLs

    /** The master playlist URL for a READY video, valid until {@code expiresAt}. */
    public String masterUrl(UUID assetId, Instant expiresAt) {
        return signed(assetId, "master.m3u8", expiresAt);
    }

    public String rungUrl(UUID assetId, MediaVariantEntity.Variant variant, Instant expiresAt) {
        return signed(assetId, variant.hlsHeight() + ".m3u8", expiresAt);
    }

    private String signed(UUID assetId, String path, Instant expiresAt) {
        long exp = expiresAt.getEpochSecond();
        return "%s/api/v1/media/%s/hls/%s?exp=%d&sig=%s".formatted(apiBaseUrl, assetId, path, exp,
                signature(assetId, path, exp));
    }

    String signature(UUID assetId, String path, long exp) {
        return Hashing.toHex(Hashing.hmacSha256(key, assetId + "|" + path + "|" + exp));
    }

    private void verify(UUID assetId, String path, long exp, String sig) {
        if (exp < clock.instant().getEpochSecond()) {
            throw new NexoraException(ErrorCode.TOKEN_EXPIRED, "This video link has expired. Reload to continue.");
        }
        byte[] expected = signature(assetId, path, exp).getBytes(StandardCharsets.US_ASCII);
        if (sig == null || !Hashing.constantTimeEquals(expected, sig.getBytes(StandardCharsets.US_ASCII))) {
            // 404 rather than 403: a guessed or edited link learns nothing about whether the asset exists.
            throw NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND);
        }
    }

    // ------------------------------------------------------------------ playlists

    @Transactional(readOnly = true)
    public String master(UUID assetId, long exp, String sig) {
        verify(assetId, "master.m3u8", exp, sig);
        List<MediaVariantEntity> rungs = rungs(assetId);
        Instant expiresAt = Instant.ofEpochSecond(exp);
        StringBuilder out = new StringBuilder("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-INDEPENDENT-SEGMENTS\n");
        for (MediaVariantEntity rung : rungs) {
            int kbps = (rung.getBitrateKbps() == null ? 1000 : rung.getBitrateKbps()) + VideoTranscoder.AUDIO_KBPS;
            out.append("#EXT-X-STREAM-INF:BANDWIDTH=").append(kbps * 1000L)
                    .append(",RESOLUTION=").append(rung.getWidth()).append('x').append(rung.getHeight())
                    .append(",CODECS=\"avc1.4d401f,mp4a.40.2\"\n")
                    .append(rungUrl(assetId, rung.getVariant(), expiresAt)).append('\n');
        }
        return out.toString();
    }

    @Transactional(readOnly = true)
    public String rung(UUID assetId, int height, long exp, String sig) {
        verify(assetId, height + ".m3u8", exp, sig);
        MediaAssetEntity asset = readyVideo(assetId);
        MediaVariantEntity rung = rungs(assetId).stream().filter(v -> v.getVariant().hlsHeight() == height)
                .findFirst().orElseThrow(() -> NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND));

        String stored = playlistCache.computeIfAbsent(rung.getStorageKey(), storageKey -> new String(
                storage.getBoundedForProcessing(storageConfig.mediaBucket(), storageKey, MAX_PLAYLIST_BYTES),
                StandardCharsets.UTF_8));

        // Segment links outlive the playlist link by the video's length plus an hour, so playback that started in
        // time can finish. They are still bounded, and each redirect re-presigns.
        long durationSeconds = asset.getDurationMs() == null ? 600 : asset.getDurationMs() / 1000 + 1;
        Instant segmentExpiry = clock.instant().plusSeconds(durationSeconds).plus(SEGMENT_GRACE);

        StringBuilder out = new StringBuilder();
        for (String line : stored.split("\n")) {
            String trimmed = line.strip();
            if (trimmed.isEmpty() || trimmed.startsWith("#")) {
                out.append(trimmed).append('\n');
            } else if (SEGMENT.matcher(trimmed).matches()) {
                out.append(signed(assetId, height + "/" + trimmed, segmentExpiry)).append('\n');
            }
            // Anything else is dropped: a line we did not write has no business reaching a player.
        }
        return out.toString();
    }

    /** A short-lived object URL for one segment, after checking the signed link. */
    @Transactional(readOnly = true)
    public String segmentRedirect(UUID assetId, int height, String segment, long exp, String sig) {
        if (!SEGMENT.matcher(segment).matches()) {
            throw NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND);
        }
        verify(assetId, height + "/" + segment, exp, sig);
        readyVideo(assetId);
        MediaVariantEntity rung = rungs(assetId).stream().filter(v -> v.getVariant().hlsHeight() == height)
                .findFirst().orElseThrow(() -> NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND));
        String directory = rung.getStorageKey().substring(0, rung.getStorageKey().lastIndexOf('/') + 1);
        return storage.presignRead(storageConfig.mediaBucket(), directory + segment,
                storageConfig.signedReadTtlPrivate()).url();
    }

    private MediaAssetEntity readyVideo(UUID assetId) {
        // A deleted or no-longer-ready asset stops playing even with a valid link.
        return assets.findLive(assetId)
                .filter(asset -> asset.getKind() == MediaAssetEntity.Kind.VIDEO && asset.isReady())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND));
    }

    private List<MediaVariantEntity> rungs(UUID assetId) {
        readyVideo(assetId);
        List<MediaVariantEntity> rungs = variants.findByAssetId(assetId).stream()
                .filter(v -> v.getVariant().isHls())
                .sorted(Comparator.comparingInt(v -> v.getVariant().hlsHeight()))
                .toList();
        if (rungs.isEmpty()) {
            throw NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND);
        }
        return rungs;
    }
}
