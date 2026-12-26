package com.nexora.comments.domain;

import com.nexora.comments.api.CommentCaseSnapshots;
import com.nexora.comments.infrastructure.CommentRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/** {@link CommentCaseSnapshots}: the stored row, whatever its state. */
@Service
public class CommentCaseSnapshotService implements CommentCaseSnapshots {

    private final CommentRepository comments;

    public CommentCaseSnapshotService(CommentRepository comments) {
        this.comments = comments;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Snapshot> commentSnapshot(UUID commentId) {
        return comments.findById(commentId).map(c -> new Snapshot(c.getId(), c.getPostId(), c.getAuthorId(),
                c.getParentCommentId(), c.getBody(), c.getState() == null ? null : c.getState().name(),
                c.getCreatedAt(), c.getEditedAt(), c.getDeletedAt(), c.getGifMediaId()));
    }
}
