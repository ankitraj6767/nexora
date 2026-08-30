package com.nexora.platform.account;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * One module's contribution to erasing an account.
 *
 * <h2>Why a participant list rather than one big saga</h2>
 * A single class that deleted everything would have to reach into fifteen modules' tables, which is exactly the
 * ownership violation {@code MODULE_BOUNDARIES.md} rule 1 exists to prevent. Worse, it would be the one file
 * that has to be edited every time a module gains a table — and the failure mode of forgetting is silent: the
 * deletion reports success and the rows stay.
 *
 * <p>So each module implements this for its own tables and the saga discovers the implementations. A module that
 * stores personal data and does not implement this shows up in {@code AccountErasureCoverage}, which compares
 * {@link #tablesCovered()} against every table in the live schema that has a user-shaped column. The gap is
 * printed at startup rather than discovered from a regulator's letter.
 *
 * <h2>Implementations must be idempotent</h2>
 * The saga is resumable: a crash halfway leaves the request {@code IN_PROGRESS} and the next pass runs every
 * participant again from the beginning. There is no per-participant progress table, on purpose — tracking
 * progress would be a second thing that can be wrong about what has happened, and a re-run of a completed
 * participant deletes zero rows and costs one index probe.
 *
 * <p>The corollary is that a participant must never do anything it cannot do twice. In particular it must not
 * decrement a counter, must not emit an event, and must not write anything whose second write would be a
 * duplicate rather than a no-op.
 *
 * <h2>Retaining something is a first-class outcome</h2>
 * {@link Result#retained()} is how a participant says "this survived, and here is why". Moderation records under
 * an appeal window, an audit row naming the account as the subject of an enforcement, an aggregate that cannot
 * be disaggregated — all real, all defensible, and all worse than useless if the person is told their data is
 * gone. Anything returned here reaches the completion record and, through it, the person: a retention we can
 * name is a retention we can justify.
 */
public interface AccountErasure {

    // ------------------------------------------------------------------ ordering bands
    //
    // Ordering exists for two reasons only: to close write paths before erasing what they write to, and to
    // leave identity until last because the tombstone records what everything else did. Within a band the
    // order is arbitrary and must not matter — a participant that depends on another participant having
    // already run is a participant in the wrong band.

    /**
     * Close the doors first. Sessions and credentials, so nothing can write during the erasure.
     *
     * <p>First for a reason that is easy to miss: the account has been signed out since the deletion was
     * requested thirty days ago, but a refresh token issued before that has a longer life than an access token,
     * and a saga that erases content before credentials leaves a window in which a token holder repopulates
     * some of it.
     */
    int ORDER_CREDENTIALS = 100;

    /** Content the account authored: posts, comments, reactions, media. */
    int ORDER_CONTENT = 200;

    /** Relationships, derived surfaces and indexes: graph, feed, notifications, search. */
    int ORDER_DERIVED = 300;

    /** Settings, preferences and consent records. */
    int ORDER_SETTINGS = 400;

    /**
     * Identity, last. Frees the handle, drops contact rows, and writes the tombstone.
     *
     * <p>Last because the tombstone is the record that the deletion happened, and writing it before the work is
     * done would make a crash look like a completed deletion.
     */
    int ORDER_IDENTITY = 900;

    /**
     * A stable name for logs, metrics and the deletion manifest.
     *
     * <p>Appears in the manifest stored on {@code privacy_deletion_replay}, which is read during a restore to
     * decide what to replay. Renaming one is therefore a schema change in disguise: an old manifest naming
     * {@code posts} must still be understood after the participant is renamed.
     */
    String participantName();

    /** One of the {@code ORDER_*} bands. */
    int order();

    /**
     * Every table this participant erases from.
     *
     * <p>Declared rather than inferred, so {@code AccountErasureCoverage} can subtract it from the live schema
     * and name what nothing covers. A participant that quietly deletes from a table it does not declare makes
     * the coverage report wrong in the direction that matters — it will claim a gap that is actually handled,
     * and the next person will believe the report over the code.
     */
    Set<String> tablesCovered();

    /**
     * Erases this module's data for the account.
     *
     * <p>Runs in its own transaction, one participant at a time. Not one transaction for the whole saga: erasing
     * an active account touches a large number of rows across a large number of tables, and a single transaction
     * would hold locks on all of them for the duration — on the hottest tables in the system. The consequence is
     * that a failure leaves a partially erased account, which is why the request stays {@code IN_PROGRESS} and
     * the saga runs again.
     *
     * <p>May throw. The saga catches, records which participant failed, and retries the whole request later. A
     * participant that swallows its own failure and returns zero is indistinguishable from one that had nothing
     * to do, and the rows stay forever.
     */
    Result erase(UUID userId);

    /**
     * @param rowsRemoved total across every table this participant touched. For the log line and the manifest;
     *                    a participant that reports zero for an account that was demonstrably active is the
     *                    signal that its table list has gone stale
     * @param retained    anything that deliberately survived. Empty is the common case
     */
    record Result(int rowsRemoved, List<Retention> retained) {

        public static Result of(int rowsRemoved) {
            return new Result(rowsRemoved, List.of());
        }

        public static Result of(int rowsRemoved, List<Retention> retained) {
            return new Result(rowsRemoved, retained == null ? List.of() : List.copyOf(retained));
        }

        public boolean isPartial() {
            return !retained.isEmpty();
        }
    }

    /**
     * Something that survived a deletion, and why.
     *
     * @param what  what was kept, in words a person can read. This reaches the person whose account it was, so
     *              "moderation records for 2 enforcement decisions" and not "moderation_decision rows"
     * @param why   the ground for keeping it. A retention with no stated ground is one nobody can challenge,
     *              which makes the whole mechanism decorative
     * @param until when it will be removed, or null when the retention has no fixed end. Null is honest and
     *              should be rare — an indefinite retention is one that needs a policy, not a default
     */
    record Retention(String what, String why, Instant until) {
    }
}
