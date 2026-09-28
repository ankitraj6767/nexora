package com.nexora.media.domain;

import com.nexora.media.infrastructure.CaptionRepository;
import com.nexora.media.infrastructure.MediaAssetRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.storage.ObjectStoragePort;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.IllformedLocaleException;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;

/**
 * Caption tracks on a video — {@code /api/v1/media/{assetId}/captions}.
 *
 * <h2>Owner only, both halves</h2>
 * The video and the caption asset must both be the caller's own, live assets; anything else is
 * {@code MEDIA_NOT_FOUND}, the same answer as for an asset that does not exist, for the reason {@code MediaService}
 * gives. Viewers never reach this: they get a video's tracks on its {@code MediaView.captions}, through whatever
 * content the video is attached to and that content's gate.
 *
 * <h2>One per language, replace on re-upload</h2>
 * Attaching a track in a language the video already has replaces the old one (whose asset is deleted), because
 * "fix a typo in my subtitles" is the common case and a 409 would make it a two-step dance. The replace deletes and
 * flushes before inserting: Hibernate orders inserts before deletes at flush, so without the explicit flush the new
 * row would hit {@code media_caption_language_unique}.
 *
 * <h2>Moderation</h2>
 * A caption is user content, and it is not separately reportable: {@code moderation}'s report intake resolves posts,
 * comments, messages, stories, pages and communities, and a caption-level target would need a new resolver there.
 * It is reachable through the video it is attached to — removing the post, story or message removes the only path
 * to the track — and it is plain text only (tags and styles are stripped at processing), which bounds what it can
 * carry to what a post body can.
 */
@Service
public class CaptionService {

    private static final Logger log = LoggerFactory.getLogger(CaptionService.class);

    /** Longest label, in code points. Matches {@code media_caption.label}. */
    static final int MAX_LABEL = 80;

    private final MediaAssetRepository assets;
    private final CaptionRepository captions;
    private final HlsService hls;
    private final ObjectStoragePort storage;
    private final NexoraProperties.Storage storageConfig;
    private final CaptionProperties config;
    private final Clock clock;

    public CaptionService(MediaAssetRepository assets, CaptionRepository captions, HlsService hls,
                          ObjectStoragePort storage, NexoraProperties properties, CaptionProperties config,
                          Clock clock) {
        this.assets = assets;
        this.captions = captions;
        this.hls = hls;
        this.storage = storage;
        this.storageConfig = properties.storage();
        this.config = config;
        this.clock = clock;
    }

    /**
     * Attaches an uploaded, processed caption asset to a video in a language.
     *
     * @throws NexoraException {@code MEDIA_NOT_FOUND} for either asset absent or not the caller's;
     *         {@code VALIDATION_FAILED} for the wrong kinds, a rejected caption file, a bad language or label, or too
     *         many tracks; {@code CONFLICT} while the caption file is still processing or when it is already attached
     *         to another video
     */
    @Transactional
    public CaptionView attach(NexoraPrincipal actor, UUID videoId, UUID captionAssetId, String language,
                              String label) {
        MediaAssetEntity video = owned(actor, videoId);
        if (video.getKind() != MediaAssetEntity.Kind.VIDEO) {
            throw NexoraException.validation("assetId", "NOT_A_VIDEO", "Captions can only be added to a video.");
        }
        if (captionAssetId == null) {
            throw NexoraException.validation("captionAssetId", "REQUIRED", "Choose the caption file to add.");
        }
        MediaAssetEntity caption = owned(actor, captionAssetId);
        if (caption.getKind() != MediaAssetEntity.Kind.CAPTION) {
            throw NexoraException.validation("captionAssetId", "NOT_A_CAPTION",
                    "That file isn't a WebVTT caption file.");
        }
        switch (caption.getStatus()) {
            case READY -> {
                // Parsed and sanitised; attachable.
            }
            case REJECTED, FAILED -> throw NexoraException.validation("captionAssetId",
                    caption.getRejectionReason() == null ? "CAPTION_REJECTED" : caption.getRejectionReason(),
                    "That caption file couldn't be used. Check it is valid WebVTT and upload it again.");
            default -> throw new NexoraException(ErrorCode.CONFLICT,
                    "That caption file is still being checked. Try again in a moment.");
        }

        String tag = canonicalLanguage(language).orElseThrow(() -> NexoraException.validation("language",
                "INVALID", "Use a language tag such as en, es or pt-BR."));
        String name = validLabel(label);

        Optional<MediaCaptionEntity> attachedElsewhere = captions.findByCaptionAssetId(captionAssetId);
        if (attachedElsewhere.isPresent()
                && !(attachedElsewhere.get().getVideoAssetId().equals(videoId)
                && attachedElsewhere.get().getLanguage().equals(tag))) {
            throw new NexoraException(ErrorCode.CONFLICT, "That caption file is already used by another track.");
        }
        if (attachedElsewhere.isPresent()) {
            // The same file, same video, same language: an idempotent retry. The label may have changed.
            MediaCaptionEntity row = attachedElsewhere.get();
            if (!row.getLabel().equals(name)) {
                row.setLabel(name);
                row = captions.save(row);
            }
            return view(video, row, caption);
        }

        Optional<MediaCaptionEntity> previous = captions.findByVideoAssetIdAndLanguage(videoId, tag);
        if (previous.isEmpty() && captions.countByVideoAssetId(videoId) >= config.maxPerVideo()) {
            throw NexoraException.validation("language", "TOO_MANY",
                    "A video can have up to %d caption languages.".formatted(config.maxPerVideo()));
        }
        Instant now = clock.instant();
        List<MediaAssetEntity> replaced = new ArrayList<>();
        if (previous.isPresent()) {
            captions.delete(previous.get());
            // Deletes must reach the database before the insert below (see the class comment).
            captions.flush();
            assets.findLive(previous.get().getCaptionAssetId()).ifPresent(old -> {
                old.softDelete(now);
                assets.save(old);
                replaced.add(old);
            });
        }

        caption.attachTo(MediaAssetEntity.AttachmentType.VIDEO_CAPTION, videoId);
        assets.save(caption);
        MediaCaptionEntity row = captions.save(new MediaCaptionEntity(Uuid7.generate(), videoId, captionAssetId,
                tag, name, now));
        removeObjectsAfterCommit(replaced);
        log.info("Caption {} attached to video {} as {} by {}", captionAssetId, videoId, tag, actor.userId());
        return view(video, row, caption);
    }

    /** The caller's video's tracks, by language. */
    @Transactional(readOnly = true)
    public List<CaptionView> list(NexoraPrincipal actor, UUID videoId) {
        MediaAssetEntity video = owned(actor, videoId);
        if (video.getKind() != MediaAssetEntity.Kind.VIDEO) {
            return List.of();
        }
        List<MediaCaptionEntity> rows = captions.findByVideoAssetIdOrderByLanguage(videoId);
        if (rows.isEmpty()) {
            return List.of();
        }
        java.util.Map<UUID, MediaAssetEntity> files = new java.util.HashMap<>();
        assets.findAllLiveByIdIn(rows.stream().map(MediaCaptionEntity::getCaptionAssetId).toList())
                .forEach(asset -> files.put(asset.getId(), asset));
        List<CaptionView> views = new ArrayList<>(rows.size());
        for (MediaCaptionEntity row : rows) {
            MediaAssetEntity file = files.get(row.getCaptionAssetId());
            if (file != null) {
                views.add(view(video, row, file));
            }
        }
        return views;
    }

    /** Removes one language's track and deletes its caption asset. Idempotent: an absent language is a no-op. */
    @Transactional
    public void delete(NexoraPrincipal actor, UUID videoId, String language) {
        owned(actor, videoId);
        String tag = canonicalLanguage(language).orElseThrow(() -> NexoraException.validation("language",
                "INVALID", "Use a language tag such as en, es or pt-BR."));
        Optional<MediaCaptionEntity> row = captions.findByVideoAssetIdAndLanguage(videoId, tag);
        if (row.isEmpty()) {
            return;
        }
        captions.delete(row.get());
        List<MediaAssetEntity> removed = new ArrayList<>();
        assets.findLive(row.get().getCaptionAssetId()).ifPresent(file -> {
            file.softDelete(clock.instant());
            assets.save(file);
            removed.add(file);
        });
        removeObjectsAfterCommit(removed);
        log.info("Caption {} removed from video {} by {}", tag, videoId, actor.userId());
    }

    // ------------------------------------------------------------------ validation

    /**
     * A BCP-47 tag, well-formed and canonicalised ({@code EN-gb} → {@code en-GB}), or empty.
     *
     * <p>{@link Locale.Builder#setLanguageTag} is the well-formedness check (it throws on anything ill-formed), and the
     * canonical form is rebuilt from language, script, region and variants only: extensions ({@code -u-…}) and
     * private-use ({@code -x-…}) subtags are refused rather than carried into a playlist attribute, and a tag must
     * have a 2–3 letter primary language.
     */
    public static Optional<String> canonicalLanguage(String raw) {
        if (raw == null) {
            return Optional.empty();
        }
        String value = raw.strip().replace('_', '-');
        if (value.isEmpty() || value.length() > 35) {
            return Optional.empty();
        }
        try {
            Locale parsed = new Locale.Builder().setLanguageTag(value).build();
            String languageSubtag = parsed.getLanguage();
            if (languageSubtag.length() < 2 || languageSubtag.length() > 3
                    || !parsed.getExtensionKeys().isEmpty()) {
                return Optional.empty();
            }
            String canonical = new Locale.Builder()
                    .setLanguage(languageSubtag)
                    .setScript(parsed.getScript())
                    .setRegion(parsed.getCountry())
                    .setVariant(parsed.getVariant())
                    .build()
                    .toLanguageTag();
            return canonical.length() <= 35 ? Optional.of(canonical) : Optional.empty();
        } catch (IllformedLocaleException e) {
            return Optional.empty();
        }
    }

    /** 1..{@value #MAX_LABEL} code points of plain text, with no quote or control character. */
    static String validLabel(String raw) {
        String value = raw == null ? "" : raw.strip();
        int length = value.codePointCount(0, value.length());
        if (length == 0 || length > MAX_LABEL) {
            throw NexoraException.validation("label", length == 0 ? "REQUIRED" : "TOO_LONG",
                    "Labels are 1 to %d characters, like \"English\" or \"Español (CC)\".".formatted(MAX_LABEL));
        }
        boolean clean = value.codePoints().allMatch(cp -> cp >= 0x20 && cp != 0x7f && cp != '"'
                && !(cp >= 0x80 && cp <= 0x9f) && cp != 0x2028 && cp != 0x2029);
        if (!clean) {
            throw NexoraException.validation("label", "INVALID_CHARACTERS",
                    "Labels can't contain quotes or control characters.");
        }
        return value;
    }

    // ------------------------------------------------------------------ internals

    private MediaAssetEntity owned(NexoraPrincipal actor, UUID assetId) {
        MediaAssetEntity asset = assets.findLive(assetId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND));
        if (!asset.getOwnerId().equals(actor.userId())) {
            throw NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND);
        }
        return asset;
    }

    private CaptionView view(MediaAssetEntity video, MediaCaptionEntity row, MediaAssetEntity file) {
        String url = null;
        Instant expiresAt = null;
        if (video.isReady() && file.isReady()) {
            expiresAt = clock.instant().plus(storageConfig.signedReadTtlPublic());
            url = hls.captionUrl(video.getId(), row.getLanguage(), expiresAt);
        }
        return new CaptionView(row.getLanguage(), row.getLabel(), row.getCaptionAssetId(), url, expiresAt,
                row.getCreatedAt());
    }

    /** Object removal after commit, so a rolled-back replace or delete never loses the bytes of a live track. */
    private void removeObjectsAfterCommit(List<MediaAssetEntity> files) {
        if (files.isEmpty()) {
            return;
        }
        Runnable remove = () -> {
            for (MediaAssetEntity file : files) {
                try {
                    storage.deletePrefix(storageConfig.mediaBucket(), file.getOwnerId() + "/" + file.getId() + "/");
                } catch (RuntimeException e) {
                    log.warn("Caption asset {} deleted but its objects could not be removed now: {}", file.getId(),
                            e.getMessage());
                }
            }
        };
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    remove.run();
                }
            });
        } else {
            remove.run();
        }
    }

    /**
     * One track as its owner sees it.
     *
     * @param url null until both the video and the caption file are ready
     */
    public record CaptionView(String language, String label, UUID captionAssetId, String url, Instant expiresAt,
                              Instant createdAt) {
    }
}
