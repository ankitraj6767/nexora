package com.nexora.moderation.api;

import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * The safety labels on content, for the visibility evaluator's final stage.
 *
 * <h2>Why the evaluator asks rather than the moderation module telling</h2>
 * The alternative design is for moderation to write a flag onto {@code posts_post} when it removes something.
 * That would be simpler and would put enforcement state inside the module that owns the content — which means
 * {@code posts}, {@code comments}, {@code messages} and {@code stories} would each need to understand what a
 * label is, and each would need to remember to check it.
 *
 * <p>Asking through this port means the label stage lives in one place, in the one evaluator, and applies to
 * every content type without any of them knowing moderation exists.
 *
 * <h2>The batch form is not an optimisation</h2>
 * {@link #labelsFor} exists because without it the label stage costs one query per item, and a stage that
 * expensive gets skipped on list surfaces. A safety label that applies on a post's detail page and not in the
 * feed is not a safety label — it is a label on a page nobody visits.
 *
 * <h2>Fail closed</h2>
 * If this port cannot answer, the evaluator must treat content as labelled rather than unlabelled. An
 * implementation that returned "no label" on failure would turn a moderation-module outage into an
 * un-removal of every removed post at once.
 */
public interface ContentSafety {

    /** The active label on one item, if any. */
    Optional<Label> labelFor(ContentType contentType, UUID contentId);

    /**
     * Active labels for a page of items of one type.
     *
     * @return only the items that have a label. An absent key means no label, which is the common case and is
     *         cheaper to represent by omission than by a map full of empties
     */
    Map<UUID, Label> labelsFor(ContentType contentType, Collection<UUID> contentIds);

    /** Content types that can carry a label. Mirrors what the schema's check constraint permits. */
    enum ContentType {
        POST, COMMENT, MESSAGE, STORY, SHORT_VIDEO, PROFILE, COMMUNITY, PAGE
    }

    /**
     * A label as the evaluator needs to see it.
     *
     * @param hidesContent  when true the item is withheld entirely. Covers a removal and also containment
     *                      pending review — from a viewer's side those are the same experience, and keeping
     *                      them distinct here would invite a caller to leak the difference
     * @param interstitial  when true the viewer may click through. The label is a warning, not a refusal
     * @param requiresAdult when true the item is withheld from accounts we do not believe to be adults
     * @param blockedRegions ISO country codes the item is withheld in, empty when not geo-blocked
     * @param reason        a short, user-presentable explanation, or null. Never the reviewer's private
     *                      rationale — that lives on the decision and no viewer-facing path can reach it
     */
    record Label(
            String type,
            boolean hidesContent,
            boolean interstitial,
            boolean requiresAdult,
            java.util.List<String> blockedRegions,
            String reason
    ) {
    }
}
