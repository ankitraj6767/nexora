package com.nexora.media.domain;

import com.nexora.media.api.MediaView;
import com.nexora.media.infrastructure.MediaAssetRepository;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * The caller's own uploads, newest first: {@code GET /api/v1/media/mine}.
 *
 * <h2>Owner-only by construction</h2>
 * The owner is the session's account and there is no id in the route, so the list holds nothing the caller could
 * not already read one asset at a time through {@code GET /media/{id}} — which is owner-only for the same reason.
 * Signed URLs are minted by {@link MediaService#renderAll}, the one place that mints them, with the usual short TTL.
 *
 * <h2>"Where used"</h2>
 * Read from the asset's own {@code attached_to_type} / {@code attached_to_id}, which {@code MediaAccess.attach}
 * sets whenever content claims an asset. That is the media module's own record, so no other module is asked. It is
 * complete for posts, comments, stories, messages and profile images; a page's avatar and cover are stored on the
 * page without claiming the asset, so such an asset reads as unattached here — the response cannot know otherwise
 * and says only what it knows.
 */
@Service
public class MediaLibraryService {

    static final String ENDPOINT = "media.mine";
    static final int DEFAULT_LIMIT = 24;
    static final int MAX_LIMIT = 48;

    private final MediaAssetRepository assets;
    private final MediaService media;
    private final SignedCursor cursors;
    private final Clock clock;

    public MediaLibraryService(MediaAssetRepository assets, MediaService media, SignedCursor cursors, Clock clock) {
        this.assets = assets;
        this.media = media;
        this.cursors = cursors;
        this.clock = clock;
    }

    /**
     * One library row.
     *
     * @param media          the asset, with renditions signed for a few minutes when it is {@code READY}
     * @param attachedToType what claims it: {@code POST}, {@code COMMENT}, {@code MESSAGE}, {@code STORY},
     *                       {@code PROFILE_AVATAR}, {@code PROFILE_COVER}, … — absent when nothing does. An
     *                       unattached upload is reaped after a day
     * @param attachedToId   the claiming content's id, absent with the type
     * @param byteSize       the uploaded size in bytes, absent before the upload completed
     */
    public record LibraryItem(
            MediaView media,
            String attachedToType,
            UUID attachedToId,
            Long byteSize,
            Instant createdAt
    ) {
    }

    @Transactional(readOnly = true)
    public Page<LibraryItem> mine(NexoraPrincipal actor, String cursor, Integer limit) {
        int capped = Math.clamp(limit == null ? DEFAULT_LIMIT : limit, 1, MAX_LIMIT);
        String filter = SignedCursor.filterHash();
        Optional<Cursor> after = cursors.decode(cursor, actor.userId(), ENDPOINT, filter);

        List<MediaAssetEntity> fetched = after.isEmpty()
                ? assets.findLibraryFirstPage(actor.userId(), Limit.of(capped + 1))
                : assets.findLibraryAfter(actor.userId(), CursorKeys.instant(after.get().sortKey()),
                        after.get().lastId(), Limit.of(capped + 1));
        boolean more = fetched.size() > capped;
        List<MediaAssetEntity> page = more ? fetched.subList(0, capped) : fetched;

        Map<UUID, MediaView> views = media.renderAll(page.stream().map(MediaAssetEntity::getId).toList());
        List<LibraryItem> items = page.stream()
                // An asset deleted between the two reads is simply absent, never a placeholder.
                .filter(asset -> views.containsKey(asset.getId()))
                .map(asset -> new LibraryItem(
                        views.get(asset.getId()),
                        asset.getAttachedToType() == null ? null : asset.getAttachedToType().name(),
                        asset.getAttachedToId(),
                        asset.getByteSize(),
                        asset.getCreatedAt()))
                .toList();

        String next = null;
        if (more) {
            MediaAssetEntity last = page.get(page.size() - 1);
            next = cursors.encode(new Cursor(last.getCreatedAt().toString(), last.getId(), actor.userId(),
                    ENDPOINT, filter, clock.instant()));
        }
        return Page.of(items, next);
    }
}
