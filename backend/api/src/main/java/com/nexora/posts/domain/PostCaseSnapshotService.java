package com.nexora.posts.domain;

import com.nexora.posts.api.PostCaseSnapshots;
import com.nexora.posts.infrastructure.PostMediaRepository;
import com.nexora.posts.infrastructure.PostRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/** {@link PostCaseSnapshots}: the stored row, whatever its state. See the interface for who may call it. */
@Service
public class PostCaseSnapshotService implements PostCaseSnapshots {

    private final PostRepository posts;
    private final PostMediaRepository media;

    public PostCaseSnapshotService(PostRepository posts, PostMediaRepository media) {
        this.posts = posts;
        this.media = media;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Snapshot> postSnapshot(UUID postId) {
        return posts.findById(postId).map(post -> new Snapshot(
                post.getId(), post.getAuthorId(), post.getKind().name(), post.getBody(),
                post.getAudience().name(), post.getState().name(), post.getCreatedAt(), post.getEditedAt(),
                post.getDeletedAt(), post.getOriginalPostId(),
                media.findByPostIdOrdered(postId).stream()
                        .map(com.nexora.posts.domain.PostMediaEntity::getMediaAssetId).toList()));
    }
}
