package com.nexora.media.domain;

import com.nexora.media.api.MediaCaseSnapshots;
import com.nexora.media.infrastructure.MediaAssetRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/** {@link MediaCaseSnapshots} over {@code media_asset}. Repository-only, like the other outward ports here. */
@Service
public class MediaCaseSnapshotService implements MediaCaseSnapshots {

    private final MediaAssetRepository assets;

    public MediaCaseSnapshotService(MediaAssetRepository assets) {
        this.assets = assets;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Snapshot> assetSnapshot(UUID assetId) {
        if (assetId == null) {
            return Optional.empty();
        }
        return assets.findById(assetId).map(asset -> new Snapshot(
                asset.getId(),
                asset.getOwnerId(),
                asset.getKind() == null ? null : asset.getKind().name(),
                asset.getStatus() == null ? null : asset.getStatus().name(),
                asset.getContentType(),
                asset.getWidth(),
                asset.getHeight(),
                asset.getDurationMs(),
                asset.getAltText(),
                asset.getAttachedToType() == null ? null : asset.getAttachedToType().name(),
                asset.getAttachedToId(),
                asset.isDeleted(),
                asset.getCreatedAt()));
    }
}
