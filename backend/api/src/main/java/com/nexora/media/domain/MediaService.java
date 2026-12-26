package com.nexora.media.domain;

import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.media.infrastructure.MediaAssetRepository;
import com.nexora.media.infrastructure.MediaVariantRepository;
import com.nexora.media.infrastructure.UploadTicketRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.storage.ObjectStoragePort;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.Set;

/**
 * Media: issuing upload tickets, confirming uploads, rendering assets, and attaching them to content.
 *
 * <h2>Bytes never pass through here</h2>
 * There is no method on this class that accepts or returns file content. Upload is a presigned PUT straight
 * to storage; read is a short-lived signed GET straight from the CDN. See {@code adr/0004} — a 512 MiB
 * upload occupying a request thread is a denial-of-service primitive, and CDN-scale egress from origin
 * instances is a cost incident rather than a performance one.
 *
 * <h2>Every limit is checked twice, on purpose</h2>
 * Content type and size are validated here, before a ticket is issued, and again by the processing worker
 * against what storage actually holds. The first check is a product affordance — it lets the client show
 * "that file is too large" immediately rather than after a two-minute upload. The second is the security
 * control, because the first one's inputs are all client-declared. Treating the first as the control is the
 * classic version of this mistake.
 */
@Service
@org.springframework.boot.context.properties.EnableConfigurationProperties({
        com.nexora.media.api.AttachmentLimits.class, CaptionProperties.class})
public class MediaService implements MediaAccess {

    private static final Logger log = LoggerFactory.getLogger(MediaService.class);

    /**
     * How many unconsumed tickets one account may hold.
     *
     * <p>The rate limiter already bounds ticket issuance per day. This bounds them per <em>moment</em>, which
     * is a different failure: a client bug in a retry loop can burn a day's allowance in seconds, and the
     * limiter's answer ("come back tomorrow") is then the wrong outcome for an honest user. Refusing at 50
     * open tickets surfaces the loop while leaving the day's budget intact.
     */
    private static final int MAX_OPEN_TICKETS = 50;

    private final MediaAssetRepository assets;
    private final MediaVariantRepository variants;
    private final UploadTicketRepository tickets;
    private final ObjectStoragePort storage;
    private final RateLimiter rateLimiter;
    private final Clock clock;
    private final NexoraProperties.Storage storageConfig;
    /** Limits with runtime overrides applied; read through {@link #limits()} at the point of use. */
    private final com.nexora.platform.config.EffectiveLimits effectiveLimits;
    private final VideoTranscoder videoTranscoder;
    private final HlsService hls;

    /** Voice-note and document allow-lists and ceilings. See {@link com.nexora.media.api.AttachmentLimits}. */
    private final com.nexora.media.api.AttachmentLimits attachmentLimits;

    /** Caption tracks, for rendering {@link MediaView#captions()} and for cleaning up with their video. */
    private final com.nexora.media.infrastructure.CaptionRepository captions;
    private final CaptionProperties captionConfig;

    public MediaService(MediaAssetRepository assets,
                        MediaVariantRepository variants,
                        UploadTicketRepository tickets,
                        ObjectStoragePort storage,
                        RateLimiter rateLimiter,
                        Clock clock,
                        NexoraProperties properties,
                          com.nexora.platform.config.EffectiveLimits effectiveLimits,
                        VideoTranscoder videoTranscoder,
                        HlsService hls,
                        com.nexora.media.api.AttachmentLimits attachmentLimits,
                        com.nexora.media.infrastructure.CaptionRepository captions,
                        CaptionProperties captionConfig) {
        this.attachmentLimits = attachmentLimits;
        this.captions = captions;
        this.captionConfig = captionConfig;
        this.videoTranscoder = videoTranscoder;
        this.hls = hls;
        this.assets = assets;
        this.variants = variants;
        this.tickets = tickets;
        this.storage = storage;
        this.rateLimiter = rateLimiter;
        this.clock = clock;
        this.storageConfig = properties.storage();
        this.effectiveLimits = effectiveLimits;
    }

    // ------------------------------------------------------------------ upload

    /**
     * Authorises one upload and returns the presigned PUT.
     *
     * @throws NexoraException {@code UNSUPPORTED_MEDIA_TYPE} for a type outside the allow-list,
     *         {@code PAYLOAD_TOO_LARGE} for a declared size over the per-kind ceiling,
     *         {@code RATE_LIMITED} when the account has too many open tickets or has exhausted its budget,
     *         {@code NOT_IMPLEMENTED} for video when no transcoder is available
     */
    @Transactional
    public UploadTicket issueTicket(NexoraPrincipal actor, String declaredContentType,
                                    long declaredByteSize) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.UPLOAD_TICKET,
                RateLimiter.userKey(actor.userId()));

        String contentType = normaliseContentType(declaredContentType);
        MediaAssetEntity.Kind kind = kindFor(contentType);
        validateSize(kind, declaredByteSize);

        // Without a transcoder a video could never become playable. Refusing with 501 is the honest answer:
        // accepting the upload and leaving the asset in PROCESSING forever would look like a slow system rather
        // than an absent feature, and the user would have spent their data allowance to find out.
        if (kind == MediaAssetEntity.Kind.VIDEO && !videoTranscoder.available()) {
            throw NexoraException.notImplemented("video-upload");
        }

        Instant now = clock.instant();
        long open = tickets.countOpenForOwner(actor.userId(), now);
        if (open >= MAX_OPEN_TICKETS) {
            log.warn("Account {} holds {} open upload tickets; refusing another", actor.userId(), open);
            throw NexoraException.rateLimited(60);
        }

        UUID assetId = Uuid7.generate();
        String storageKey = originalKey(actor.userId(), assetId, contentType);

        MediaAssetEntity asset = MediaAssetEntity.pending(
                assetId, actor.userId(), kind, storageKey, contentType, declaredByteSize, now);
        assets.save(asset);

        Instant expiresAt = now.plus(storageConfig.signedUploadTtl());
        UploadTicketEntity ticket = new UploadTicketEntity(
                Uuid7.generate(), assetId, actor.userId(), contentType, declaredByteSize,
                storageKey, now, expiresAt);
        tickets.save(ticket);

        ObjectStoragePort.PresignedUpload presigned = storage.presignUpload(
                storageConfig.uploadsBucket(),
                storageKey,
                contentType,
                declaredByteSize,
                storageConfig.signedUploadTtl());

        // Deliberately logs neither the URL nor the key's signature: a presigned URL is a credential.
        log.info("Issued upload ticket {} for asset {} (owner={}, kind={}, {} bytes)",
                ticket.getId(), assetId, actor.userId(), kind, declaredByteSize);

        return new UploadTicket(
                assetId,
                ticket.getId(),
                presigned.url(),
                presigned.method(),
                presigned.headers(),
                presigned.expiresAt());
    }

    /**
     * Confirms that the client finished uploading.
     *
     * <p>Trusts nothing the client says beyond "look now". The declared type and size are compared against
     * what storage actually holds, and a mismatch refuses the asset rather than adopting the observed values
     * — an object whose length differs from the pinned {@code Content-Length} means the pin did not hold,
     * and the correct response to a broken security control is to stop, not to record the new reality.
     *
     * <p>Idempotent: completing an already-completed asset returns its current view. Clients retry on flaky
     * mobile networks, and a second completion is the expected case rather than an error.
     *
     * @throws NexoraException {@code MEDIA_NOT_FOUND} when the asset is absent or belongs to someone else,
     *         {@code TOKEN_EXPIRED} when the ticket lapsed before the bytes arrived,
     *         {@code MEDIA_REJECTED} when storage holds nothing or holds something inconsistent
     */
    @Transactional
    public MediaView completeUpload(NexoraPrincipal actor, UUID assetId) {
        MediaAssetEntity asset = ownedLiveAsset(actor, assetId);

        if (asset.getStatus() != MediaAssetEntity.Status.PENDING) {
            // Already past the gate. Re-running the checks would be harmless but would also re-read storage
            // on every retry, so the completed view is returned directly.
            return render(asset);
        }

        UploadTicketEntity ticket = tickets.findNewestForAsset(assetId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND));

        Instant now = clock.instant();
        if (ticket.isExpired(now)) {
            // The object may well be there — S3 accepted the PUT while the signature was valid. But we
            // stopped vouching for it at expiry, and adopting it now would mean the TTL bounded nothing.
            asset.markRejected("TICKET_EXPIRED");
            assets.save(asset);
            throw new NexoraException(ErrorCode.TOKEN_EXPIRED,
                    "That upload took too long. Please try again.");
        }

        Optional<ObjectStoragePort.ObjectMetadata> stored =
                storage.head(storageConfig.uploadsBucket(), asset.getStorageKey());
        if (stored.isEmpty()) {
            log.info("Completion for asset {} found no object in storage", assetId);
            throw new NexoraException(ErrorCode.MEDIA_REJECTED,
                    "We didn't receive that file. Please try uploading it again.");
        }

        ObjectStoragePort.ObjectMetadata metadata = stored.get();
        if (metadata.contentLength() != ticket.getDeclaredByteSize()) {
            // The pinned Content-Length did not hold. Either the presign conditions were not applied or the
            // object was replaced. Both are reasons to refuse.
            log.warn("Asset {} length mismatch: authorised {} bytes, storage holds {}",
                    assetId, ticket.getDeclaredByteSize(), metadata.contentLength());
            asset.markRejected("SIZE_MISMATCH");
            assets.save(asset);
            throw new NexoraException(ErrorCode.MEDIA_REJECTED,
                    "That file didn't upload correctly. Please try again.");
        }

        asset.markUploaded(metadata.contentLength(), now);
        assets.save(asset);
        ticket.consume(now);
        tickets.save(ticket);

        log.info("Asset {} uploaded ({} bytes); queued for processing", assetId, metadata.contentLength());
        return render(asset);
    }

    /**
     * Creates an asset from bytes the <em>server</em> fetched, for {@link GifService#importGif}.
     *
     * <p>Joins the ordinary pipeline at the point an upload completion would: the bytes are written to the uploads
     * bucket under the same owner-prefixed key a ticket would have minted, and the row is saved {@code UPLOADED},
     * which is what {@link MediaProcessingWorker} claims. So an imported GIF is scanned, probed for bombs,
     * re-encoded and promoted exactly like an uploaded one — nothing about it is trusted because we fetched it.
     *
     * <p>{@code putDerived} into the <em>uploads</em> bucket is the one departure from that port's usual callers,
     * and it keeps the port's rule: these bytes never came from a client request body. They came from an
     * allow-listed CDN through {@code SafeHttpClient.getBytes}, bounded by the caller's ceiling, and they sit in
     * the uploads bucket only until the worker replaces them with its own encode.
     *
     * @throws NexoraException {@code UNSUPPORTED_MEDIA_TYPE} or {@code PAYLOAD_TOO_LARGE} under the same rules a
     *         ticket applies
     */
    @Transactional
    public MediaView importFetched(NexoraPrincipal actor, byte[] bytes, String declaredContentType) {
        String contentType = normaliseContentType(declaredContentType);
        MediaAssetEntity.Kind kind = kindFor(contentType);
        validateSize(kind, bytes == null ? 0 : bytes.length);

        Instant now = clock.instant();
        UUID assetId = Uuid7.generate();
        String storageKey = originalKey(actor.userId(), assetId, contentType);
        MediaAssetEntity asset = MediaAssetEntity.pending(
                assetId, actor.userId(), kind, storageKey, contentType, bytes.length, now);
        storage.putDerived(storageConfig.uploadsBucket(), storageKey, bytes, contentType);
        asset.markUploaded(bytes.length, now);
        assets.save(asset);

        log.info("Imported asset {} (owner={}, kind={}, {} bytes); queued for processing",
                assetId, actor.userId(), kind, bytes.length);
        return render(asset);
    }

    // ------------------------------------------------------------------ read / edit

    /**
     * Reads one asset the caller owns.
     *
     * <p>Owner-scoped rather than viewer-scoped: a viewer reaches media through the content it is attached
     * to, and that content's own gate is the authorization. Exposing a "read any asset by id" endpoint would
     * create a second, weaker path to the same bytes — the classic way a privacy model acquires a hole.
     */
    @Transactional(readOnly = true)
    public MediaView readOwn(NexoraPrincipal actor, UUID assetId) {
        return render(ownedLiveAsset(actor, assetId));
    }

    /**
     * Sets or clears the alt text.
     *
     * <p>Clearing is permitted and does not substitute a generated description. A confidently wrong
     * description is worse for somebody using a screen reader than an acknowledged missing one, because the
     * first cannot be detected and the second can.
     */
    @Transactional
    public MediaView setAltText(NexoraPrincipal actor, UUID assetId, String altText) {
        MediaAssetEntity asset = ownedLiveAsset(actor, assetId);

        String value = altText == null ? null : altText.strip();
        if (value != null && value.isEmpty()) {
            value = null;
        }
        if (value != null
                && com.nexora.platform.text.LinearScanner.codePointLength(value) > limits().altTextMaxChars()) {
            throw NexoraException.validation("altText", "TOO_LONG",
                    "Descriptions can be up to %d characters.".formatted(limits().altTextMaxChars()));
        }

        asset.setAltText(value);
        assets.save(asset);
        return render(asset);
    }

    /**
     * Soft-deletes an asset the caller owns, and removes its objects from storage.
     *
     * <p>The row survives so that an asset referenced by an already-published post degrades to an absent
     * image rather than a dangling id, and so a moderation case retains its evidence trail. The objects do
     * not survive, because "I deleted that photo" has to mean the bytes are gone.
     */
    @Transactional
    public void delete(NexoraPrincipal actor, UUID assetId) {
        MediaAssetEntity asset = ownedLiveAsset(actor, assetId);

        asset.softDelete(clock.instant());
        assets.save(asset);
        List<MediaAssetEntity> captionAssets = deleteCaptionsWith(asset);

        // Best-effort, and deliberately after the row is marked. If storage is unavailable the asset is
        // still deleted from the user's point of view and the orphan reaper will retry the objects; the
        // reverse order would delete bytes for a transaction that then rolled back.
        try {
            storage.delete(storageConfig.uploadsBucket(), asset.getStorageKey());
            for (MediaVariantEntity variant : variants.findByAssetId(assetId)) {
                storage.delete(storageConfig.mediaBucket(), variant.getStorageKey());
            }
            if (asset.getKind() == MediaAssetEntity.Kind.VIDEO) {
                // HLS segments have no rows of their own; they live under the asset's prefix.
                storage.deletePrefix(storageConfig.mediaBucket(), asset.getOwnerId() + "/" + assetId + "/");
            }
            for (MediaAssetEntity caption : captionAssets) {
                storage.deletePrefix(storageConfig.mediaBucket(), caption.getOwnerId() + "/" + caption.getId() + "/");
            }
        } catch (RuntimeException e) {
            log.warn("Asset {} marked deleted but its objects could not be removed now: {}",
                    assetId, e.getMessage());
        }

        log.info("Asset {} deleted by {}", assetId, actor.userId());
    }

    /**
     * Deleting a video deletes its caption tracks: the rows, and the caption assets (soft, like the video). Deleting a
     * caption asset directly removes its {@code media_caption} row, so a video never lists a track whose file is gone.
     *
     * @return caption assets whose objects the caller should remove
     */
    private List<MediaAssetEntity> deleteCaptionsWith(MediaAssetEntity asset) {
        if (asset.getKind() == MediaAssetEntity.Kind.CAPTION) {
            captions.findByCaptionAssetId(asset.getId()).ifPresent(captions::delete);
            return List.of();
        }
        if (asset.getKind() != MediaAssetEntity.Kind.VIDEO) {
            return List.of();
        }
        List<MediaCaptionEntity> rows = captions.findByVideoAssetIdOrderByLanguage(asset.getId());
        if (rows.isEmpty()) {
            return List.of();
        }
        List<MediaAssetEntity> captionAssets = assets.findAllLiveByIdIn(
                rows.stream().map(MediaCaptionEntity::getCaptionAssetId).toList());
        Instant now = clock.instant();
        for (MediaAssetEntity caption : captionAssets) {
            caption.softDelete(now);
            assets.save(caption);
        }
        captions.deleteAll(rows);
        return captionAssets;
    }

    // ------------------------------------------------------------------ MediaAccess

    @Override
    @Transactional
    public List<UUID> attach(UUID ownerId, AttachmentTarget target, UUID targetId,
                             List<UUID> requestedIds) {
        if (target == AttachmentTarget.COMMENT) {
            throw new IllegalArgumentException("Comments require the exact READY GIF claim");
        }
        if (requestedIds == null || requestedIds.isEmpty()) {
            return List.of();
        }

        // Deduplicated with order preserved: a client that sends the same asset twice meant to send it once,
        // and a gallery rendering the same photo in slots 1 and 3 looks like a bug in our product.
        List<UUID> ordered = new ArrayList<>(new LinkedHashSet<>(requestedIds));
        if (ordered.size() > limits().mediaPerPostMax()) {
            ordered = ordered.subList(0, limits().mediaPerPostMax());
        }

        Map<UUID, MediaAssetEntity> found = assets.findAllLiveByIdIn(ordered).stream()
                .collect(java.util.stream.Collectors.toMap(MediaAssetEntity::getId, a -> a));

        // Claim in a consistent order while returning the author's gallery order.
        Set<UUID> attached = new java.util.HashSet<>();
        for (UUID id : ordered.stream().sorted().toList()) {
            MediaAssetEntity asset = found.get(id);
            if (asset == null) {
                log.debug("Asset {} requested for {} {} is absent or deleted; omitted", id, target, targetId);
                continue;
            }
            if (!asset.getOwnerId().equals(ownerId)) {
                // Not a stale id. Somebody is trying to attribute another account's photo to their own post,
                // and unlike the other failures here that is worth refusing loudly.
                log.warn("Account {} attempted to attach asset {} owned by {}",
                        ownerId, id, asset.getOwnerId());
                throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
            }
            if (asset.getKind() == MediaAssetEntity.Kind.CAPTION) {
                // A caption track belongs to a video, through /media/{videoId}/captions, and to nothing else.
                log.debug("Asset {} is a caption track and cannot be attached to {}; omitted", id, target);
                continue;
            }
            if (!target.equals(AttachmentTarget.MESSAGE)
                    && (asset.getKind() == MediaAssetEntity.Kind.AUDIO
                    || asset.getKind() == MediaAssetEntity.Kind.DOCUMENT)) {
                // Voice notes and documents are message-only. Omitted like any other unusable id, so an avatar,
                // a story or a post can never end up rendering a PDF — each caller that wants a friendlier error
                // checks kindsOf first, as posts does.
                log.debug("Asset {} is {} and cannot be attached to {}; omitted", id, asset.getKind(), target);
                continue;
            }
            if (assets.claimAttachment(id, ownerId, target.name(), targetId) == 1) {
                attached.add(id);
            } else {
                log.debug("Asset {} is not confirmed, is rejected, or belongs to another target; omitted", id);
            }
        }

        return ordered.stream().filter(attached::contains).toList();
    }

    @Override
    @Transactional
    public boolean claimReadyCommentGif(UUID ownerId, UUID commentId, UUID assetId) {
        if (ownerId == null || commentId == null || assetId == null) {
            return false;
        }
        return assets.claimReadyCommentGif(ownerId, commentId, assetId) == 1;
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, MediaView> renderReadyCommentGifs(Collection<CommentGifRef> references) {
        if (references == null || references.isEmpty()) {
            return Map.of();
        }
        // Reject contradictory references for a comment rather than choosing its media heuristically.
        Map<UUID, Set<CommentGifRef>> byComment = references.stream()
                .collect(java.util.stream.Collectors.groupingBy(CommentGifRef::commentId,
                        java.util.stream.Collectors.toSet()));
        Map<UUID, CommentGifRef> expected = new LinkedHashMap<>();
        byComment.forEach((id, refs) -> {
            if (refs.size() == 1) {
                expected.put(id, refs.iterator().next());
            }
        });
        if (expected.isEmpty()) {
            return Map.of();
        }

        List<MediaAssetEntity> eligible = new ArrayList<>();
        Map<UUID, UUID> commentOfAsset = new LinkedHashMap<>();
        List<UUID> assetIds = expected.values().stream().map(CommentGifRef::assetId).distinct().toList();
        for (Object[] row : assets.readyCommentGifClaims(assetIds)) {
            MediaAssetEntity asset = (MediaAssetEntity) row[0];
            UUID owner = (UUID) row[1];
            UUID comment = (UUID) row[2];
            CommentGifRef reference = expected.get(comment);
            if (reference != null && reference.ownerId().equals(owner) && reference.assetId().equals(asset.getId())
                    && asset.getKind() == MediaAssetEntity.Kind.GIF && asset.isReady()) {
                eligible.add(asset);
                commentOfAsset.put(asset.getId(), comment);
            }
        }
        Map<UUID, MediaView> result = new LinkedHashMap<>();
        renderFound(eligible, true).forEach((asset, view) -> result.put(commentOfAsset.get(asset), view));
        return Map.copyOf(result);
    }

    @Override
    @Transactional
    public void releaseCommentGif(UUID ownerId, UUID commentId, UUID assetId) {
        if (ownerId != null && commentId != null && assetId != null) {
            assets.releaseCommentGif(ownerId, commentId, assetId);
        }
    }

    @Override
    @Transactional
    public void detachAll(AttachmentTarget target, UUID targetId) {
        List<MediaAssetEntity> attached = assets.findByAttachment(target.name(), targetId);
        for (MediaAssetEntity asset : attached) {
            asset.detach();
            assets.save(asset);
        }
        if (!attached.isEmpty()) {
            log.debug("Detached {} asset(s) from {} {}", attached.size(), target, targetId);
        }
    }

    @Override
    @Transactional
    public void detachAssets(AttachmentTarget target, Collection<UUID> assetIds) {
        if (assetIds == null || assetIds.isEmpty()) {
            return;
        }
        MediaAssetEntity.AttachmentType type = MediaAssetEntity.AttachmentType.valueOf(target.name());
        int released = 0;
        for (MediaAssetEntity asset : assets.findAllById(assetIds)) {
            if (asset.getAttachedToType() == type) {
                asset.detach();
                assets.save(asset);
                released++;
            }
        }
        if (released > 0) {
            log.debug("Released {} {} asset(s) by id", released, target);
        }
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, String> kindsOf(Collection<UUID> assetIds) {
        if (assetIds == null || assetIds.isEmpty()) {
            return Map.of();
        }
        return assets.findAllLiveByIdIn(assetIds).stream().collect(java.util.stream.Collectors.toMap(
                MediaAssetEntity::getId, asset -> asset.getKind().name()));
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, String> statusesOf(Collection<UUID> assetIds) {
        if (assetIds == null || assetIds.isEmpty()) {
            return Map.of();
        }
        return assets.findAllLiveByIdIn(assetIds).stream().collect(java.util.stream.Collectors.toMap(
                MediaAssetEntity::getId, asset -> asset.getStatus().name()));
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, MediaView> renderAll(Collection<UUID> assetIds) {
        if (assetIds == null || assetIds.isEmpty()) {
            return Map.of();
        }

        return renderFound(assets.findAllLiveByIdIn(assetIds), false);
    }

    private Map<UUID, MediaView> renderFound(List<MediaAssetEntity> found, boolean requireGifOriginal) {
        if (found.isEmpty()) {
            return Map.of();
        }

        // One variant query for the whole page. Per-asset lookup here is the N+1 that makes a gallery feed
        // unaffordable, and every asset in the page needs it.
        Map<UUID, List<MediaVariantEntity>> variantsByAsset =
                variants.findByAssetIdIn(found.stream().map(MediaAssetEntity::getId).toList()).stream()
                        .collect(java.util.stream.Collectors.groupingBy(MediaVariantEntity::getAssetId));

        Map<UUID, List<MediaCaptionEntity>> captionsByVideo = captionsFor(found);

        Map<UUID, MediaView> views = new LinkedHashMap<>();
        for (MediaAssetEntity asset : found) {
            List<MediaVariantEntity> renditions = variantsByAsset.getOrDefault(asset.getId(), List.of());
            if (requireGifOriginal && renditions.stream().noneMatch(v ->
                    v.getVariant() == MediaVariantEntity.Variant.ORIGINAL && "image/gif".equals(v.getContentType()))) {
                continue;
            }
            views.put(asset.getId(),
                    render(asset, renditions, captionsByVideo.getOrDefault(asset.getId(), List.of())));
        }
        return Map.copyOf(views);
    }

    // ------------------------------------------------------------------ internals

    private MediaAssetEntity ownedLiveAsset(NexoraPrincipal actor, UUID assetId) {
        MediaAssetEntity asset = assets.findLive(assetId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND));
        if (!asset.getOwnerId().equals(actor.userId())) {
            // 404 rather than 403: confirming that an asset exists but belongs to someone else tells an
            // enumerator which ids are real.
            throw NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND);
        }
        return asset;
    }

    private MediaView render(MediaAssetEntity asset) {
        return render(asset, variants.findByAssetId(asset.getId()),
                captionsFor(List.of(asset)).getOrDefault(asset.getId(), List.of()));
    }

    /**
     * Ready caption tracks for the READY videos among {@code found}: two queries for a whole page (the rows, then the
     * caption assets' states), and none at all for a page without video.
     */
    private Map<UUID, List<MediaCaptionEntity>> captionsFor(List<MediaAssetEntity> found) {
        List<UUID> videoIds = found.stream()
                .filter(a -> a.getKind() == MediaAssetEntity.Kind.VIDEO && a.isReady())
                .map(MediaAssetEntity::getId)
                .toList();
        if (videoIds.isEmpty()) {
            return Map.of();
        }
        List<MediaCaptionEntity> rows = captions.findByVideoAssetIdInOrderByLanguage(videoIds);
        if (rows.isEmpty()) {
            return Map.of();
        }
        java.util.Set<UUID> ready = new java.util.HashSet<>();
        for (MediaAssetEntity caption : assets.findAllLiveByIdIn(
                rows.stream().map(MediaCaptionEntity::getCaptionAssetId).toList())) {
            if (caption.getKind() == MediaAssetEntity.Kind.CAPTION && caption.isReady()) {
                ready.add(caption.getId());
            }
        }
        Map<UUID, List<MediaCaptionEntity>> byVideo = new LinkedHashMap<>();
        for (MediaCaptionEntity row : rows) {
            if (ready.contains(row.getCaptionAssetId())) {
                byVideo.computeIfAbsent(row.getVideoAssetId(), id -> new ArrayList<>()).add(row);
            }
        }
        return byVideo;
    }

    private MediaView render(MediaAssetEntity asset, List<MediaVariantEntity> assetVariants,
                             List<MediaCaptionEntity> assetCaptions) {
        List<MediaView.Rendition> renditions = new ArrayList<>(assetVariants.size());
        if (asset.isReady()) {
            // Ordered smallest first so a client that does not recognise a variant name can still pick by
            // position and get something sensible rather than the 2048px original.
            List<MediaVariantEntity> sorted = new ArrayList<>(assetVariants);
            sorted.sort(java.util.Comparator.comparingInt(v -> {
                int edge = v.getVariant().longestEdge();
                if (v.getVariant().isHls()) {
                    // After the poster, smallest rung first.
                    return Integer.MAX_VALUE - 10_000 + v.getVariant().hlsHeight();
                }
                return edge == 0 ? Integer.MAX_VALUE - 20_000 : edge;
            }));

            // HLS links are this API's own HMAC URLs, not S3 presigns, so they are not bound by the 15-minute
            // presign ceiling. The public TTL lets a player that attaches on first play (not on render) still find
            // its playlist valid; each segment redirect still presigns for minutes.
            java.time.Instant expiresAt = clock.instant().plus(storageConfig.signedReadTtlPublic());
            boolean hasHls = false;
            for (MediaVariantEntity variant : sorted) {
                if (variant.getVariant().isHls()) {
                    // A signed playlist URL on this API, not a presigned object: see HlsService.
                    hasHls = true;
                    renditions.add(new MediaView.Rendition(
                            variant.getVariant().name(),
                            hls.rungUrl(asset.getId(), variant.getVariant(), expiresAt),
                            expiresAt,
                            variant.getWidth(),
                            variant.getHeight(),
                            variant.getByteSize(),
                            variant.getContentType(),
                            variant.getBitrateKbps()));
                    continue;
                }
                ObjectStoragePort.PresignedRead read = storage.presignRead(
                        storageConfig.mediaBucket(),
                        variant.getStorageKey(),
                        storageConfig.signedReadTtlPrivate());
                renditions.add(new MediaView.Rendition(
                        variant.getVariant().name(),
                        read.url(),
                        read.expiresAt(),
                        variant.getWidth(),
                        variant.getHeight(),
                        variant.getByteSize(),
                        variant.getContentType(),
                        null));
            }
            if (hasHls) {
                // The adaptive master, last: what a player should actually be given.
                renditions.add(new MediaView.Rendition("HLS", hls.masterUrl(asset.getId(), expiresAt), expiresAt,
                        asset.getWidth(), asset.getHeight(), null, HlsService.PLAYLIST_TYPE, null));
            }
        }

        // FAILED and REJECTED report different codes because they mean different things to the user: one is
        // ours and retryable, the other is a decision.
        String failureCode = switch (asset.getStatus()) {
            case REJECTED -> asset.getRejectionReason() == null ? "REJECTED" : asset.getRejectionReason();
            case FAILED -> "PROCESSING_FAILED";
            default -> null;
        };

        // Caption links carry the same HMAC-and-expiry credential as the playlists, minted here — after whatever gate
        // let the caller render this asset — and only for a READY video.
        List<MediaView.Caption> captionViews = new ArrayList<>(assetCaptions.size());
        if (asset.getKind() == MediaAssetEntity.Kind.VIDEO && asset.isReady() && !assetCaptions.isEmpty()) {
            java.time.Instant expiresAt = clock.instant().plus(storageConfig.signedReadTtlPublic());
            for (MediaCaptionEntity caption : assetCaptions) {
                captionViews.add(new MediaView.Caption(caption.getLanguage(), caption.getLabel(),
                        hls.captionUrl(asset.getId(), caption.getLanguage(), expiresAt), expiresAt));
            }
        }

        return new MediaView(
                asset.getId(),
                asset.getKind().name(),
                asset.getStatus().name(),
                asset.getContentType(),
                asset.getWidth(),
                asset.getHeight(),
                asset.getDurationMs(),
                asset.getAltText(),
                asset.getBlurhash(),
                List.copyOf(renditions),
                failureCode,
                captionViews);
    }

    /**
     * Maps a content type to a kind, refusing anything outside the configured allow-lists.
     *
     * <p>An allow-list rather than a deny-list, and {@code image/svg+xml} is absent from it deliberately: SVG
     * is a script container, and one served from a domain that holds session cookies is stored XSS
     * ({@code THREAT_MODEL.md} §7.11).
     */
    private MediaAssetEntity.Kind kindFor(String contentType) {
        if (limits().allowedImageTypes().contains(contentType)) {
            return MediaAssetEntity.Kind.IMAGE;
        }
        if (limits().allowedVideoTypes().contains(contentType)) {
            return MediaAssetEntity.Kind.VIDEO;
        }
        if ("image/gif".equals(contentType)) {
            return MediaAssetEntity.Kind.GIF;
        }
        // Message-only kinds. Accepted at the ticket like any other upload; what they may be attached to is the
        // attaching module's decision — posts refuse them, messages carry them alone.
        if (attachmentLimits.allowedAudioTypes().contains(contentType)) {
            return MediaAssetEntity.Kind.AUDIO;
        }
        if (attachmentLimits.allowedDocumentTypes().contains(contentType)) {
            return MediaAssetEntity.Kind.DOCUMENT;
        }
        // A caption track, attachable only to a video (POST /media/{videoId}/captions). Parsed strictly and
        // re-serialised as plain text by the processing worker before anything serves it.
        if (captionConfig.enabled() && CaptionProperties.CONTENT_TYPE.equals(contentType)) {
            return MediaAssetEntity.Kind.CAPTION;
        }
        throw new NexoraException(ErrorCode.UNSUPPORTED_MEDIA_TYPE,
                "We don't support that file type yet.");
    }

    private void validateSize(MediaAssetEntity.Kind kind, long declaredBytes) {
        if (declaredBytes <= 0) {
            throw NexoraException.validation("byteSize", "REQUIRED",
                    "We need the file size before we can accept an upload.");
        }
        long ceiling = ceilingFor(kind);
        if (declaredBytes > ceiling) {
            // Caption ceilings are in kilobytes; "the 0 MB limit" would be a true statement nobody could act on.
            throw new NexoraException(ErrorCode.PAYLOAD_TOO_LARGE, ceiling < 1024 * 1024
                    ? "That file is larger than the %d KB limit.".formatted(ceiling / 1024)
                    : "That file is larger than the %d MB limit.".formatted(ceiling / (1024 * 1024)));
        }
    }

    /** The byte ceiling for one kind. Shared with the processing worker, so the two can never disagree. */
    long ceilingFor(MediaAssetEntity.Kind kind) {
        return switch (kind) {
            case VIDEO -> limits().maxVideoBytes();
            case AUDIO -> attachmentLimits.maxAudioBytes();
            case DOCUMENT -> attachmentLimits.maxDocumentBytes();
            case CAPTION -> captionConfig.maxBytes();
            default -> limits().maxImageBytes();
        };
    }

    private static String normaliseContentType(String value) {
        if (value == null || value.isBlank()) {
            throw NexoraException.validation("contentType", "REQUIRED",
                    "We need the file type before we can accept an upload.");
        }
        // Strip any parameters (`image/jpeg; charset=binary`) and fold case, then compare exactly. Substring
        // matching on a content type is how `image/jpeg-and-also-html` gets accepted.
        int semicolon = value.indexOf(';');
        String base = semicolon < 0 ? value : value.substring(0, semicolon);
        return base.strip().toLowerCase(Locale.ROOT);
    }

    /**
     * The storage key for an asset's original bytes.
     *
     * <p>Owner-prefixed so that account deletion is a prefix delete, and so a per-prefix IAM policy is
     * expressible later. The extension comes from our own type mapping, never from a client-supplied
     * filename — a filename is attacker-controlled and has no business appearing in a key.
     */
    private static String originalKey(UUID ownerId, UUID assetId, String contentType) {
        return "%s/%s/original.%s".formatted(ownerId, assetId, extensionFor(contentType));
    }

    static String extensionFor(String contentType) {
        return switch (contentType) {
            case "image/jpeg" -> "jpg";
            case "image/png" -> "png";
            case "image/webp" -> "webp";
            case "image/heic" -> "heic";
            case "image/heif" -> "heif";
            case "image/avif" -> "avif";
            case "image/gif" -> "gif";
            case "video/mp4" -> "mp4";
            case "video/quicktime" -> "mov";
            case "video/webm" -> "webm";
            case "audio/mpeg" -> "mp3";
            case "audio/mp4" -> "m4a";
            case "audio/aac" -> "aac";
            case "audio/ogg" -> "ogg";
            case "audio/webm" -> "weba";
            case "application/pdf" -> "pdf";
            case "text/plain" -> "txt";
            case "text/vtt" -> "vtt";
            // Unreachable while kindFor() runs first, but a silent "bin" is better than an exception in a
            // key-building helper if a type is ever added to the allow-list and not to this map.
            default -> "bin";
        };
    }

    /**
     * What a client needs to perform the upload.
     *
     * @param headers headers the client must send <b>exactly</b>. They are part of the signature, so S3
     *                refuses a PUT that alters one — this is a requirement, not a suggestion
     */
    public record UploadTicket(
            UUID assetId,
            UUID ticketId,
            String url,
            String method,
            Map<String, String> headers,
            Instant expiresAt
    ) {
        /** Never prints the URL: it carries a signature and is treated as a credential. */
        @Override
        public String toString() {
            return "UploadTicket[assetId=%s, ticketId=%s, expiresAt=%s]"
                    .formatted(assetId, ticketId, expiresAt);
        }
    }


    /** The limits in effect now, runtime overrides applied ({@code PUT /api/v1/admin/config}). */
    private NexoraProperties.Limits limits() {
        return effectiveLimits.current();
    }
}
