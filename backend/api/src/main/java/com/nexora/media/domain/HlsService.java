package com.nexora.media.domain;

import com.nexora.media.infrastructure.CaptionRepository;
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
 *
 * <h2>Captions</h2>
 * A video's caption tracks ({@code media_caption}) are served the same way: {@code captions/<lang>.vtt} is the
 * sanitised track itself, and {@code captions/<lang>.m3u8} a one-segment subtitle playlist around it that the master
 * playlist lists as its {@code SUBTITLES} rendition group. The track is served through the API rather than redirected
 * to storage because a {@code <track>} element needs it on a CORS-able origin and it is small (bounded at upload).
 * It is always our own serialisation ({@link WebVttParser}), never the uploaded bytes.
 */
@Service
public class HlsService {

    public static final String PLAYLIST_TYPE = "application/vnd.apple.mpegurl";
    private static final Pattern SEGMENT = Pattern.compile("^seg_\\d{4}\\.ts$");
    private static final Duration SEGMENT_GRACE = Duration.ofHours(1);
    private static final int MAX_PLAYLIST_BYTES = 1_000_000;

    private static final String CAPTION_TYPE = "text/vtt";
    /** Subtitle rendition group id in the master playlist. */
    private static final String SUBTITLES_GROUP = "subs";

    private final MediaAssetRepository assets;
    private final MediaVariantRepository variants;
    private final CaptionRepository captions;
    private final CaptionProperties captionConfig;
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
                      NexoraProperties properties, Clock clock, CaptionRepository captions,
                      CaptionProperties captionConfig) {
        this.assets = assets;
        this.variants = variants;
        this.captions = captions;
        this.captionConfig = captionConfig;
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

    /** The sanitised WebVTT track for one language of a video. */
    public String captionUrl(UUID videoAssetId, String language, Instant expiresAt) {
        return signed(videoAssetId, "captions/" + language + ".vtt", expiresAt);
    }

    /** The one-segment HLS subtitle playlist wrapping {@link #captionUrl}. */
    public String captionPlaylistUrl(UUID videoAssetId, String language, Instant expiresAt) {
        return signed(videoAssetId, "captions/" + language + ".m3u8", expiresAt);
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
        // The SUBTITLES rendition group, one entry per ready caption track. DEFAULT=NO: captions are the viewer's
        // choice, and AUTOSELECT lets a player pick the one matching the device language.
        List<MediaCaptionEntity> tracks = readyCaptions(assetId);
        for (MediaCaptionEntity track : tracks) {
            out.append("#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"").append(SUBTITLES_GROUP)
                    .append("\",NAME=\"").append(attributeSafe(track.getLabel()))
                    .append("\",LANGUAGE=\"").append(track.getLanguage())
                    .append("\",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO,URI=\"")
                    .append(captionPlaylistUrl(assetId, track.getLanguage(), expiresAt)).append("\"\n");
        }
        for (MediaVariantEntity rung : rungs) {
            int kbps = (rung.getBitrateKbps() == null ? 1000 : rung.getBitrateKbps()) + VideoTranscoder.AUDIO_KBPS;
            out.append("#EXT-X-STREAM-INF:BANDWIDTH=").append(kbps * 1000L)
                    .append(",RESOLUTION=").append(rung.getWidth()).append('x').append(rung.getHeight());
            // Older renditions did not persist this metadata. CODECS is optional; omitting an
            // unknown value is safer than advertising a level or audio stream that is not present.
            if (HlsCodecs.verified(rung.getHlsCodecs())) {
                out.append(",CODECS=\"").append(rung.getHlsCodecs()).append('"');
            }
            if (!tracks.isEmpty()) {
                out.append(",SUBTITLES=\"").append(SUBTITLES_GROUP).append('"');
            }
            out.append('\n').append(rungUrl(assetId, rung.getVariant(), expiresAt)).append('\n');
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

    // ------------------------------------------------------------------ captions

    /** The subtitle media playlist for one language: a single WebVTT segment spanning the video. */
    @Transactional(readOnly = true)
    public String captionPlaylist(UUID assetId, String language, long exp, String sig) {
        requireLanguageShape(language);
        verify(assetId, "captions/" + language + ".m3u8", exp, sig);
        MediaAssetEntity video = readyVideo(assetId);
        readyCaption(assetId, language);
        long durationMs = video.getDurationMs() == null ? 600_000 : Math.max(1, video.getDurationMs());
        long target = (durationMs + 999) / 1000;
        Instant trackExpiry = clock.instant().plusSeconds(target).plus(SEGMENT_GRACE);
        return "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:" + target + "\n"
                + "#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n"
                + "#EXTINF:" + (durationMs / 1000) + "." + String.format(java.util.Locale.ROOT, "%03d", durationMs % 1000)
                + ",\n"
                + captionUrl(assetId, language, trackExpiry) + "\n"
                + "#EXT-X-ENDLIST\n";
    }

    /** The sanitised track itself, with an {@code X-TIMESTAMP-MAP} header for HLS players. */
    @Transactional(readOnly = true)
    public String captionTrack(UUID assetId, String language, long exp, String sig) {
        requireLanguageShape(language);
        verify(assetId, "captions/" + language + ".vtt", exp, sig);
        readyVideo(assetId);
        MediaAssetEntity captionAsset = readyCaption(assetId, language);
        MediaVariantEntity original = variants.findByAssetId(captionAsset.getId()).stream()
                .filter(v -> v.getVariant() == MediaVariantEntity.Variant.ORIGINAL
                        && CAPTION_TYPE.equals(v.getContentType()))
                .findFirst()
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND));
        // Escaping can grow a track up to five-fold (& -> &amp;), so the read bound is the upload ceiling times six.
        String stored = playlistCache.computeIfAbsent(original.getStorageKey(), storageKey -> new String(
                storage.getBoundedForProcessing(storageConfig.mediaBucket(), storageKey,
                        captionConfig.maxBytes() * 6), StandardCharsets.UTF_8));
        return WebVttParser.withTimestampMap(stored, captionConfig.hlsMpegtsOffset());
    }

    /** Ready caption tracks of a video, by language. Package-private for MediaService's renderer. */
    List<MediaCaptionEntity> readyCaptions(UUID videoAssetId) {
        List<MediaCaptionEntity> rows = captions.findByVideoAssetIdOrderByLanguage(videoAssetId);
        if (rows.isEmpty()) {
            return List.of();
        }
        java.util.Set<UUID> ready = new java.util.HashSet<>();
        for (MediaAssetEntity asset : assets.findAllLiveByIdIn(
                rows.stream().map(MediaCaptionEntity::getCaptionAssetId).toList())) {
            if (asset.getKind() == MediaAssetEntity.Kind.CAPTION && asset.isReady()) {
                ready.add(asset.getId());
            }
        }
        return rows.stream().filter(row -> ready.contains(row.getCaptionAssetId())).toList();
    }

    private MediaAssetEntity readyCaption(UUID videoAssetId, String language) {
        MediaCaptionEntity row = captions.findByVideoAssetIdAndLanguage(videoAssetId, language)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND));
        return assets.findLive(row.getCaptionAssetId())
                .filter(asset -> asset.getKind() == MediaAssetEntity.Kind.CAPTION && asset.isReady())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND));
    }

    /** Letters, digits and hyphens only — the shape of a canonical tag — before it goes near a lookup or a path. */
    private static void requireLanguageShape(String language) {
        if (language == null || language.isEmpty() || language.length() > 35) {
            throw NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND);
        }
        for (int i = 0; i < language.length(); i++) {
            char c = language.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-';
            if (!ok) {
                throw NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND);
            }
        }
    }

    /** A label as a quoted-string attribute: no quote, no line break (both refused at attach; this is the backstop). */
    private static String attributeSafe(String label) {
        StringBuilder out = new StringBuilder(label.length());
        label.codePoints().forEach(cp -> {
            if (cp == '"') {
                out.append('\'');
            } else if (cp >= 0x20 && cp != 0x7f) {
                out.appendCodePoint(cp);
            }
        });
        return out.toString();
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
