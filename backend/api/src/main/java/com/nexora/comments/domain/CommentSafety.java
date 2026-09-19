package com.nexora.comments.domain;

import com.nexora.moderation.api.ContentSafety;
import com.nexora.privacy.api.ContentLabel;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Safety labels for comments.
 *
 * <h2>Removing a comment did not remove it</h2>
 * {@code ContentSafety.ContentType} has listed {@code COMMENT} since the moderation module was built, the
 * enforcement ladder happily writes a {@code moderation_safety_label} row against a comment id, and the
 * decision form accepts a removal. Nothing read it. {@code CommentService.thread} filtered on the post's gate
 * and on the comment's own {@code state} — {@code PUBLISHED} / {@code HELD} / {@code HIDDEN}, which are the
 * <em>post author's</em> controls — and never asked moderation anything.
 *
 * <p>So a reviewer could remove a comment for harassment, see the case close, see the strike applied, and the
 * comment stayed exactly where it was for every reader. Every signal in the moderation console said the
 * content was gone. That is the most expensive kind of defect in a trust and safety system: it does not
 * degrade the product, it makes the product lie to the people operating it, and the only way to discover it is
 * for a reporter to complain twice.
 *
 * <h2>Why an adapter here rather than moderation writing a flag on the comment</h2>
 * The same reason {@code ContentSafety} exists at all, and it is worth restating because the shortcut is
 * tempting. If moderation set {@code comments_comment.removed_at}, then {@code comments} would need to
 * understand labels — and so would {@code posts}, {@code stories}, {@code messaging} and every future content
 * type — and each would have to remember to check. Asking through the port keeps the label stage in one
 * evaluator and applies it to every content type without any of them knowing moderation exists.
 *
 * <p>This class is therefore a translation layer and nothing more, exactly like {@code PostVisibility}'s and
 * {@code StoryVisibility}'s label methods. It converts {@code moderation}'s richer {@code Label} — which
 * carries a type name, a reason and blocked regions — into {@code privacy}'s three booleans, because the
 * evaluator needs no more than that and because {@code privacy} must not import {@code moderation}.
 *
 * <h2>Fail closed</h2>
 * {@code ContentSafety}'s contract says an implementation that cannot answer must report content as labelled
 * rather than unlabelled, and this adapter must not undo that. It adds no try/catch: an exception propagates
 * and the read fails, which is the correct outcome. Catching it and returning {@link ContentLabel#NONE} would
 * turn a moderation outage into the simultaneous un-removal of every removed comment on the platform.
 */
@Component
public class CommentSafety {

    private final ContentSafety contentSafety;

    public CommentSafety(ContentSafety contentSafety) {
        this.contentSafety = contentSafety;
    }

    /** The label on one comment, or {@link ContentLabel#NONE}. */
    @Transactional(readOnly = true)
    public ContentLabel labelFor(UUID commentId) {
        return labelFor(commentId, null);
    }

    /**
     * As {@link #labelFor(UUID)}, resolving a geo restriction against this viewer's country.
     *
     * <p>A null country withholds any geo-restricted comment — see {@code ContentSafety.Label.withheldIn}.
     */
    @Transactional(readOnly = true)
    public ContentLabel labelFor(UUID commentId, String viewerCountry) {
        return contentSafety.labelFor(ContentSafety.ContentType.COMMENT, commentId)
                .map(label -> translate(label, viewerCountry))
                .orElse(ContentLabel.NONE);
    }

    /**
     * Labels for a page of comments, in one query.
     *
     * <p>The batch form is not an optimisation, for the reason {@code ContentSafety} gives: a per-comment query
     * makes the label stage expensive enough that somebody eventually skips it on the thread view, and a label
     * that applies on a permalink but not in the thread is not a label — it is a label on a page nobody visits.
     *
     * @return only the comments that carry a label. An absent key means no label, which is the common case
     */
    @Transactional(readOnly = true)
    public Map<UUID, ContentLabel> labelsFor(Collection<UUID> commentIds) {
        return labelsFor(commentIds, null);
    }

    /** As {@link #labelsFor(Collection)}, resolving geo restrictions against this viewer's country. */
    @Transactional(readOnly = true)
    public Map<UUID, ContentLabel> labelsFor(Collection<UUID> commentIds, String viewerCountry) {
        if (commentIds == null || commentIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, ContentLabel> translated = new LinkedHashMap<>();
        contentSafety.labelsFor(ContentSafety.ContentType.COMMENT, commentIds)
                .forEach((commentId, label) ->
                        translated.put(commentId, translate(label, viewerCountry)));
        return Map.copyOf(translated);
    }

    /**
     * The comment ids that are withheld outright from everybody.
     *
     * <p>A convenience over {@link #labelsFor} for the thread path, which needs a membership test rather than
     * the labels themselves. Deliberately only {@code hidesContent}: an interstitial or adult label is a
     * decision about a <em>particular viewer</em> and belongs to the evaluator, which has the viewer's age band
     * and region. Collapsing those into "hidden" here would withhold a click-through warning from everybody,
     * which is a different and wrong enforcement outcome.
     */
    @Transactional(readOnly = true)
    public Set<UUID> withheldAmong(Collection<UUID> commentIds) {
        return withheldAmong(commentIds, null);
    }

    /** As {@link #withheldAmong(Collection)}, resolving geo restrictions against this viewer's country. */
    @Transactional(readOnly = true)
    public Set<UUID> withheldAmong(Collection<UUID> commentIds, String viewerCountry) {
        Map<UUID, ContentLabel> labels = labelsFor(commentIds, viewerCountry);
        if (labels.isEmpty()) {
            return Set.of();
        }
        return labels.entrySet().stream()
                .filter(entry -> entry.getValue().hidesContent())
                .map(Map.Entry::getKey)
                .collect(java.util.stream.Collectors.toUnmodifiableSet());
    }

    /**
     * Folds the geo restriction into {@code hidesContent}.
     *
     * <p>Not a fourth boolean on {@code ContentLabel}: a removal and a geo restriction are the same experience
     * for a reader, and a distinct flag would let a caller disclose which one applied.
     */
    private static ContentLabel translate(ContentSafety.Label label, String viewerCountry) {
        return new ContentLabel(
                label.withholdsFrom(viewerCountry), label.requiresAdult(), label.interstitial());
    }
}
