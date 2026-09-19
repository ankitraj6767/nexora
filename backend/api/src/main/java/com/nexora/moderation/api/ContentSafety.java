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

        /**
         * Whether this label withholds the item from a viewer in the given country.
         *
         * <h2>What this closes</h2>
         * {@code blockedRegions} was carried on this record, populated by {@code GEO_RESTRICTION}, documented as
         * "ISO country codes the item is withheld in" — and <b>read by nothing</b>. Every translation into
         * {@code privacy.api.ContentLabel} dropped it. So a reviewer could act on a legal demand to restrict
         * content in a jurisdiction, watch the case close, and the content stayed visible everywhere. The console
         * reported an outcome it had not achieved.
         *
         * <p>The rule lives on the record rather than in each translating module because there are four of them —
         * {@code posts}, {@code stories}, {@code comments}, {@code search} — and a geo rule implemented four times
         * is a geo rule that will eventually differ in one of them.
         *
         * <h2>An unknown viewer country withholds, and that is deliberate</h2>
         * The asymmetry is the whole design decision here, so it is worth stating plainly rather than leaving in
         * the code.
         *
         * <p>A geo restriction is issued in response to a legal demand about a specific jurisdiction. Serving the
         * item to somebody who might be inside that jurisdiction is a legal exposure; withholding it from somebody
         * who is outside it is an over-restriction of their reading. Those are not symmetric, and this codebase
         * already resolves the same tension the same way — {@code RegionalPolicyResolver} falls back to the
         * strictest profile when it cannot resolve a region, and {@code EnforcementService.labelsFor} treats an
         * unreadable label table as "labelled and hidden" so an outage cannot un-remove removed content.
         *
         * <p>The cost is real and should be understood: {@code identity_user.country_code} is populated only for
         * accounts that supplied a country at registration, so today a geo restriction behaves like a removal for
         * everybody else. That is why {@code CountryRegions} exists — the fix for the over-restriction is to
         * populate the country, not to loosen this.
         *
         * @param viewerCountry ISO-3166 alpha-2, or null when the viewer's country is unknown — including for an
         *                      anonymous reader, who has no account to carry one
         */
        public boolean withheldIn(String viewerCountry) {
            if (blockedRegions == null || blockedRegions.isEmpty()) {
                // Not geo-blocked at all. The overwhelmingly common case, and it must not be affected by an
                // unknown viewer country — otherwise "fail closed" would hide every labelled item from every
                // anonymous reader.
                return false;
            }
            if (viewerCountry == null || viewerCountry.isBlank()) {
                return true;
            }
            String normalised = viewerCountry.strip().toUpperCase(java.util.Locale.ROOT);
            return blockedRegions.stream()
                    .filter(java.util.Objects::nonNull)
                    .anyMatch(blocked ->
                            blocked.strip().toUpperCase(java.util.Locale.ROOT).equals(normalised));
        }

        /**
         * Whether the item is withheld from this viewer for any reason this label expresses.
         *
         * <p>Folds {@link #hidesContent()} and {@link #withheldIn(String)} into the single boolean the privacy
         * evaluator's label stage consumes. Collapsing them is correct rather than lossy: from a reader's side a
         * removal and a geo restriction are the same experience — the item is not there — and keeping them
         * distinct in the viewer-facing path would invite a caller to leak which one applied, which tells a reader
         * in a restricted jurisdiction that the content exists and is being withheld from them specifically.
         */
        public boolean withholdsFrom(String viewerCountry) {
            return hidesContent || withheldIn(viewerCountry);
        }
    }
}
