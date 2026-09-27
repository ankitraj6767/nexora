package com.nexora.stories.domain;

import com.nexora.stories.api.StoryCaseSnapshots;
import com.nexora.stories.infrastructure.StoryRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/** {@link StoryCaseSnapshots}: the stored row, expired or not. */
@Service
public class StoryCaseSnapshotService implements StoryCaseSnapshots {

    private final StoryRepository stories;

    public StoryCaseSnapshotService(StoryRepository stories) {
        this.stories = stories;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Snapshot> storySnapshot(UUID storyId) {
        return stories.findById(storyId).map(s -> new Snapshot(s.getId(), s.getAuthorId(),
                s.getKind() == null ? null : s.getKind().name(), s.getTextBody(), s.getMediaAssetId(),
                s.getAudience() == null ? null : s.getAudience().name(), s.getCreatedAt(), s.getExpiresAt(),
                s.getArchivedAt(), s.getDeletedAt()));
    }
}
