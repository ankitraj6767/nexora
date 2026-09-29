package com.nexora.comments.domain;

import com.nexora.comments.api.CommentAccess;
import com.nexora.comments.api.CommentText;
import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * The {@code comments} side of {@link CommentText}.
 *
 * <p>Runs {@link CommentAccess#resolveForReader} — the same composite gate a report goes through — and reads the body
 * only for a comment that passed it. There is no second copy of the gate here to drift.
 */
@Service
public class CommentTextService implements CommentText {

    private final CommentAccess access;
    private final CommentRepository comments;

    public CommentTextService(CommentAccess access, CommentRepository comments) {
        this.access = access;
        this.comments = comments;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<ReadableText> readableBy(NexoraPrincipal reader, UUID commentId) {
        return access.resolveForReader(reader, commentId)
                .flatMap(facts -> comments.findLive(facts.commentId())
                        .map(comment -> new ReadableText(comment.getId(), comment.getPostId(),
                                comment.getBody() == null ? "" : comment.getBody())));
    }
}
