package com.nexora.platform.account;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * One module's contribution to a copy of somebody's account.
 *
 * <h2>The mirror of {@link AccountErasure}, and deliberately so</h2>
 * The two answer the same question from opposite ends: erasure asks "what of this person do you hold, so it can
 * be destroyed", and export asks "what of this person do you hold, so it can be handed over". A module that
 * implements one and not the other is claiming those answers differ, which is almost always a bug — either it is
 * keeping data it will not disclose, or disclosing data it will not delete.
 *
 * <p>{@code AccountExportCoverage} checks that pairing at startup and names any module that implements only one.
 * It is a report rather than a boot failure, because a legitimate asymmetry exists and has to be expressible:
 * {@code feed} erases a timeline and exports nothing, since a timeline is a cache of other people's posts and
 * not a record of the person.
 *
 * <h2>Participants read, and must not write</h2>
 * Every implementation runs inside a read-only transaction. That is not a convention to be careful about — the
 * transaction is genuinely {@code readOnly}, so an accidental write fails. An export that mutated the account it
 * was describing would make the archive a report on a state that no longer exists by the time it is read.
 *
 * <h2>Naming an omission is a first-class outcome</h2>
 * {@link Sink#omit} is how a participant says "we hold this and it is not in here, for this reason". Every
 * omission reaches the archive's README, where the person reading it can see it. This matters more than it
 * looks: an export that quietly leaves something out is worse than one that declines to include it and says so,
 * because the first misrepresents what the platform holds and the second is a disclosure the person can
 * challenge.
 */
public interface AccountExport {

    // ------------------------------------------------------------------ ordering
    //
    // Ordering only decides where a dataset appears in the archive's index, so it is presentation and not
    // correctness. It is still worth getting right: somebody opening their own export wants to find themselves
    // first and their audit trail last, not an alphabetical list starting at "auth".

    /** Who they are: handle, profile, contact addresses. */
    int ORDER_IDENTITY = 100;

    /** What they made: posts, comments, reactions, media. */
    int ORDER_CONTENT = 200;

    /** Who they know: follows, friendships, blocks, mutes. */
    int ORDER_GRAPH = 300;

    /** What they said in private, and what they were told. */
    int ORDER_MESSAGES = 400;

    /** How they configured the product, and what they consented to. */
    int ORDER_SETTINGS = 500;

    /** Security and enforcement history: sessions, sign-ins, reports, strikes. */
    int ORDER_HISTORY = 600;

    /**
     * A stable name, used for logs and as the prefix of this participant's dataset files.
     *
     * <p>Shares the value with {@link AccountErasure#participantName()} where both exist, because the coverage
     * report pairs them by name. Renaming one and not the other produces a report claiming two half-covered
     * modules where there is one fully covered module.
     */
    String participantName();

    /** One of the {@code ORDER_*} bands. */
    int order();

    /**
     * Every table this participant reads from, with the columns it discloses.
     *
     * <p>Declared rather than inferred so that two things become checkable: that the columns still exist (a
     * rename otherwise shortens the archive silently — see {@code TableExporter#assertColumnsExist}), and that
     * a column holding a secret is never in the list. The second is a review property rather than an automated
     * one, and the reason it is reviewable at all is that the whole disclosure surface is one map per module
     * instead of a {@code SELECT *} spread across thirteen classes.
     *
     * @return table name → the columns disclosed from it. Empty for a participant that discloses nothing from
     *         its own tables and only writes derived datasets
     */
    Map<String, List<String>> disclosedColumns();

    /**
     * Writes this participant's datasets.
     *
     * <p>May throw. The worker records which participant failed and retries the whole export later, so a
     * participant that swallows its own failure and writes an empty dataset is the worst possible outcome: the
     * person receives an archive that says, in effect, that they have no messages.
     */
    void export(UUID userId, Sink sink);

    /**
     * Where a participant writes.
     *
     * <p>Handed in rather than returned, so a participant never holds the archive and cannot buffer a dataset in
     * memory to return it. The archive is written to disk as it is produced.
     */
    interface Sink {

        /**
         * Opens a dataset. One file in the archive.
         *
         * @param name  file-safe, lower-case, unique across the whole archive. Prefixed with the participant
         *              name by convention, so {@code messaging_messages_sent} rather than {@code messages}
         * @param title what this is, in words. Appears as the row's heading in the archive index
         * @param description what a person needs in order to understand the file. This is read by somebody who
         *                    does not know our schema, so "the posts you wrote, newest last" and not
         *                    "posts_post rows where author_id = you"
         */
        Dataset dataset(String name, String title, String description);

        /**
         * Records something held and deliberately not included.
         *
         * @param what what is missing, in the person's terms
         * @param why  the reason. An omission with no stated reason is one nobody can challenge, which makes
         *             the mechanism decorative
         */
        void omit(String what, String why);
    }

    /** An open dataset. Rows are serialised as they arrive; nothing accumulates. */
    interface Dataset {

        /**
         * Appends one row.
         *
         * <p>Keys become JSON field names as given. Values are serialised by type: temporal values as ISO-8601,
         * {@code jsonb} as embedded JSON rather than a string containing JSON, and {@code byte[]} as base64.
         */
        void row(Map<String, ?> row);

        /** How many rows have been written. */
        long rowCount();
    }
}
