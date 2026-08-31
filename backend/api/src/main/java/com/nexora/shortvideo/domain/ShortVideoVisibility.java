package com.nexora.shortvideo.domain;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.posts.api.PostAccess;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Whether a viewer may see a short video.
 *
 * <h2>This module does not run the visibility algorithm, and that is the whole design</h2>
 * Every other content module has a {@code *Visibility} adapter that calls {@link
 * com.nexora.privacy.domain.VisibilityEvaluator} with its own inputs. This one does not, and the reason is worth
 * stating plainly: <b>a short video is a post</b>. It has the same author, the same audience, the same safety
 * label and the same block rules, because those all live on the companion post row.
 *
 * <p>So the gate here is one call to {@link PostAccess#resolveForActor}, which runs the real evaluator with
 * {@code posts}' own inputs. Writing a fourth adapter would mean a second answer to "can A see this video", and
 * the two would drift — a moderation label applied to the post would hide the post and leave the video playing.
 * That is not a hypothetical: it is exactly the defect {@code PostVisibility}'s own javadoc records finding.
 *
 * <p>{@code ModuleBoundaryArchTest.onlyKnownCallersReachTheEvaluator} pins the list of classes that reach the
 * evaluator across a module boundary. This class is deliberately not on it.
 *
 * <h2>The audience column on the video row is a pre-filter, never a decision</h2>
 * {@code shortvideo_item.audience} exists so the immersive feed's index scan can be partial on
 * {@code audience = 'PUBLIC'}. It is a candidate narrowing. The decision is always the post's, which is why
 * {@link #visible} discards a candidate whose post does not resolve rather than trusting the column it was
 * selected by.
 */
@Component
public class ShortVideoVisibility {

    private final PostAccess posts;

    public ShortVideoVisibility(PostAccess posts) {
        this.posts = posts;
    }

    /** Whether this viewer may see this video, decided by its companion post. */
    @Transactional(readOnly = true)
    public boolean canView(NexoraPrincipal viewer, ShortVideoEntity item) {
        if (item == null || item.isDeleted()) {
            return false;
        }
        if (item.getPostId() == null) {
            // Unreachable for any row this module created. Failing closed rather than trusting it, because the
            // alternative — treating "no companion post" as "no restrictions" — would make an unreachable state
            // world-readable if a migration or a manual insert ever produced one.
            return false;
        }
        return posts.resolveForActor(viewer, item.getPostId()).isPresent();
    }

    /** Decides, and throws {@code 404} when denied. Existence is private, so never {@code 403}. */
    @Transactional(readOnly = true)
    public void enforce(NexoraPrincipal viewer, ShortVideoEntity item) {
        if (!canView(viewer, item)) {
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
    }

    /**
     * Filters a candidate set to what this viewer may see.
     *
     * <p>One {@link PostAccess#resolveForActor} per candidate, which looks like an N+1 and is the deliberate
     * cost of not having a second evaluator. It is affordable because the page is small (ten videos, not a
     * hundred) and because {@code posts} batches its own loads internally per call. If the immersive feed's page
     * size ever grows, the fix is a batch method on {@code PostAccess} — not a copy of the gate here.
     */
    @Transactional(readOnly = true)
    public List<ShortVideoEntity> visible(NexoraPrincipal viewer, List<ShortVideoEntity> candidates) {
        if (candidates.isEmpty()) {
            return List.of();
        }
        List<ShortVideoEntity> allowed = new ArrayList<>(candidates.size());
        for (ShortVideoEntity candidate : candidates) {
            if (canView(viewer, candidate)) {
                allowed.add(candidate);
            }
        }
        return List.copyOf(allowed);
    }

    /** The companion post's author, for surfaces that need it without loading the video. */
    @Transactional(readOnly = true)
    public UUID authorOfPost(NexoraPrincipal viewer, UUID postId) {
        return posts.resolveForActor(viewer, postId)
                .map(PostAccess.PostFacts::authorId)
                .orElse(null);
    }
}
