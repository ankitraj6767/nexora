package com.nexora.privacy.api;

/**
 * A safety label, reduced to the three facts the visibility gate needs.
 *
 * <h2>Why {@code privacy} defines its own type instead of using moderation's</h2>
 * {@code moderation.api.ContentSafety.Label} carries more: a label type name, a reason string, blocked regions.
 * The evaluator needs none of that, and importing it would give {@code privacy} a dependency on
 * {@code moderation} — which already depends on {@code privacy}, because report intake gates its target through
 * the privacy service. That would be a cycle between two modules that are both meant to be extractable.
 *
 * <p>So this is the narrow shape, and callers translate. Three booleans is a small enough contract that the
 * translation is obviously correct, and it means the evaluator stays a pure function with no module imports at
 * all — which is what lets it be enumerated exhaustively in tests.
 *
 * @param hidesContent  the item is withheld entirely. Covers both a removal and containment pending review;
 *                      those are the same experience from a viewer's side, and keeping them distinct here would
 *                      invite a caller to leak which one it is
 * @param requiresAdult withheld from accounts we do not believe to be adults
 * @param interstitial  shown behind a warning the viewer may click through. Not a denial — this is the one label
 *                      shape that permits access, and the gate returns allow for it
 */
public record ContentLabel(
        boolean hidesContent,
        boolean requiresAdult,
        boolean interstitial
) {

    /**
     * No label. Used rather than null at call sites that want to be explicit.
     *
     * <p>The evaluator accepts null too, because most callers have no label for most items and threading an
     * instance through would be noise. Both mean the same thing.
     */
    public static final ContentLabel NONE = new ContentLabel(false, false, false);

    public boolean isNone() {
        return !hidesContent && !requiresAdult && !interstitial;
    }
}
