package com.nexora.posts.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PollView;
import com.nexora.posts.infrastructure.PollOptionRepository;
import com.nexora.posts.infrastructure.PollRepository;
import com.nexora.posts.infrastructure.PollReadRow;
import com.nexora.posts.infrastructure.PollVoteRepository;
import com.nexora.posts.infrastructure.PostRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Polls: created with their post, voted on separately.
 *
 * <h2>Creation is not a separate endpoint</h2>
 * A poll has no independent existence — {@code posts_poll.post_id} is {@code NOT NULL UNIQUE} — so it is
 * created inside {@code PostService.create}'s transaction from a block on the same request. A
 * {@code POST /polls} endpoint would allow a poll with no post, or a post that briefly has none, and either
 * state is one somebody would eventually have to write code to handle.
 *
 * <h2>Voting is gated by the post, not by the poll</h2>
 * Every read and write here re-runs the post's visibility gate. A poll on a friends-only post must not be
 * votable by a stranger who happens to hold the poll id, and the poll table knows nothing about audiences —
 * so the check has to reach back to the post. That is why this service depends on {@link PostVisibility}
 * rather than being a self-contained CRUD service.
 */
@Service
public class PollService {

    private static final Logger log = LoggerFactory.getLogger(PollService.class);

    /** The fewest options a poll can have. One option is not a question. */
    public static final int MIN_OPTIONS = 2;

    private final PollRepository polls;
    private final PollOptionRepository options;
    private final PollVoteRepository votes;
    private final PostRepository posts;
    private final PostVisibility visibility;
    private final NexoraProperties.Limits limits;
    private final Clock clock;

    public PollService(PollRepository polls,
                       PollOptionRepository options,
                       PollVoteRepository votes,
                       PostRepository posts,
                       PostVisibility visibility,
                       NexoraProperties properties,
                       Clock clock) {
        this.polls = polls;
        this.options = options;
        this.votes = votes;
        this.posts = posts;
        this.visibility = visibility;
        this.limits = properties.limits();
        this.clock = clock;
    }

    // ------------------------------------------------------------------ creation

    /**
     * Attaches a poll to a post being published.
     *
     * <p>Called from within {@code PostService.create}'s transaction, so a rejected poll rejects the whole
     * post rather than publishing a poll-kind post with no poll.
     *
     * @return the created poll
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public PollEntity attach(UUID postId, CreatePollCommand command, Instant now) {
        List<String> labels = normaliseLabels(command.options());

        Duration duration = command.duration() == null
                ? Duration.ofDays(1)
                : command.duration();
        if (duration.compareTo(PollEntity.MIN_DURATION) < 0
                || duration.compareTo(PollEntity.MAX_DURATION) > 0) {
            throw NexoraException.validation("poll.durationSeconds", "OUT_OF_RANGE",
                    "A poll must run for between %d minutes and %d days."
                            .formatted(PollEntity.MIN_DURATION.toMinutes(),
                                    PollEntity.MAX_DURATION.toDays()));
        }

        String question = command.question() == null ? null : command.question().strip();
        if (question != null && question.isEmpty()) {
            question = null;
        }
        if (question != null && question.length() > PollEntity.QUESTION_MAX) {
            throw NexoraException.validation("poll.question", "TOO_LONG",
                    "A poll question can be up to %d characters.".formatted(PollEntity.QUESTION_MAX));
        }

        PollEntity poll = PollEntity.open(Uuid7.generate(), postId, question,
                command.multipleChoice(), now.plus(duration), now);
        polls.save(poll);

        List<PollOptionEntity> rows = new ArrayList<>(labels.size());
        for (int index = 0; index < labels.size(); index++) {
            rows.add(PollOptionEntity.of(Uuid7.generate(), poll.getId(), labels.get(index), index));
        }
        options.saveAll(rows);

        log.info("Poll {} attached to post {} with {} option(s), closing {}",
                poll.getId(), postId, rows.size(), poll.getClosesAt());
        return poll;
    }

    /**
     * Validates and de-duplicates the option labels.
     *
     * <p>Duplicates are refused rather than silently merged. Two identical options are almost always a typo,
     * and merging them would change the author's ballot without telling them; but if it were deliberate, the
     * results would be uninterpretable because votes would split arbitrarily between identical rows.
     */
    private List<String> normaliseLabels(List<String> raw) {
        if (raw == null) {
            throw NexoraException.validation("poll.options", "REQUIRED", "Add some options to vote on.");
        }
        /*
         * Two collections, deliberately.
         *
         * `labels` keeps what the author actually typed, in their order, because that is what appears on the
         * ballot — an author who writes "Yes" must not be shown "yes". `seen` holds a case-folded key used
         * only for comparison.
         *
         * One set cannot do both jobs. Comparing on the stored label makes the check case-sensitive, which is
         * how "Yes" and "yes " were both accepted: `strip()` handled the trailing space and nothing handled
         * the capital. On a ballot those two options are indistinguishable to a voter, so votes split
         * arbitrarily between them and the result becomes uninterpretable — precisely the outcome this method
         * exists to prevent. Folding the stored label instead would fix the comparison by corrupting the
         * author's wording.
         */
        List<String> labels = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();

        for (String label : raw) {
            if (label == null || label.isBlank()) {
                throw NexoraException.validation("poll.options", "BLANK_OPTION",
                        "Every option needs a label.");
            }
            String cleaned = label.strip();
            if (cleaned.length() > PollOptionEntity.LABEL_MAX) {
                throw NexoraException.validation("poll.options", "TOO_LONG",
                        "An option can be up to %d characters.".formatted(PollOptionEntity.LABEL_MAX));
            }
            // Locale.ROOT, not the default locale. `toLowerCase()` without one folds 'I' to a dotless 'ı' in a
            // Turkish locale, so the same ballot would be judged differently depending on the server's
            // locale — two options colliding on one machine and not on another.
            if (!seen.add(cleaned.toLowerCase(java.util.Locale.ROOT))) {
                throw NexoraException.validation("poll.options", "DUPLICATE_OPTION",
                        "Each option must be different.");
            }
            labels.add(cleaned);
        }
        if (labels.size() < MIN_OPTIONS) {
            throw NexoraException.validation("poll.options", "TOO_FEW",
                    "A poll needs at least %d options.".formatted(MIN_OPTIONS));
        }
        if (labels.size() > limits.pollOptionsMax()) {
            throw NexoraException.validation("poll.options", "TOO_MANY",
                    "A poll can have up to %d options.".formatted(limits.pollOptionsMax()));
        }
        return List.copyOf(labels);
    }

    // ------------------------------------------------------------------ voting

    /**
     * Casts or changes a vote.
     *
     * <p>Replaces the voter's previous selections rather than adding to them, for both poll kinds. For a
     * single-choice poll that is the only sane behaviour; for multiple-choice it makes the request describe
     * the voter's whole intended ballot, which is idempotent — sending the same set twice leaves the same
     * state, so a client retry is safe without an {@code Idempotency-Key}.
     *
     * @throws NexoraException {@code POST_NOT_FOUND} when the post is gone or invisible,
     *         {@code POLL_NOT_FOUND}, {@code POLL_CLOSED}, or {@code VALIDATION_FAILED} for an option that
     *         does not belong to this poll
     */
    @Transactional
    public PollView vote(NexoraPrincipal voter, UUID postId, UUID pollId, List<UUID> optionIds) {
        PostEntity post = posts.findLive(postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        // The post's gate, not the poll's. See the class javadoc.
        visibility.enforce(voter, post);

        // The lock is taken for both kinds. It was tempting to take it only for single-choice — the
        // uniqueness it protects is only needed there — but the multiple-choice path also does a
        // delete-then-insert of the voter's ballot, and two concurrent requests interleaving those produces a
        // ballot that is a mix of both. Serialising one poll's voters is the acceptable cost; a poll with a
        // wrong-looking total is not.
        PollEntity poll = polls.findByIdForUpdate(pollId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POLL_NOT_FOUND));
        if (!poll.getPostId().equals(postId)) {
            // The poll exists but belongs to a different post. Reported as absent rather than as a mismatch:
            // confirming it exists elsewhere would make this endpoint a probe.
            throw NexoraException.notFound(ErrorCode.POLL_NOT_FOUND);
        }

        Instant now = clock.instant();
        if (!poll.isOpenAt(now)) {
            throw new NexoraException(ErrorCode.POLL_CLOSED);
        }

        List<UUID> chosen = optionIds == null ? List.of() : optionIds.stream().distinct().toList();
        if (chosen.isEmpty()) {
            throw NexoraException.validation("optionIds", "REQUIRED", "Pick an option.");
        }
        if (!poll.isMultipleChoice() && chosen.size() > 1) {
            throw NexoraException.validation("optionIds", "SINGLE_CHOICE_ONLY",
                    "This poll allows one choice.");
        }
        for (UUID optionId : chosen) {
            // Checked per option because the schema cannot: posts_poll_vote's two foreign keys do not
            // constrain each other, so an option from another poll would otherwise be accepted and would
            // inflate a count on a poll this voter is not voting in.
            if (!options.belongsToPoll(optionId, pollId)) {
                throw NexoraException.validation("optionIds", "UNKNOWN_OPTION",
                        "That isn't an option on this poll.");
            }
        }

        List<UUID> previous = votes.findOptionIdsFor(pollId, voter.userId());
        if (!previous.isEmpty()) {
            votes.deleteVotesBy(pollId, voter.userId());
            for (UUID optionId : previous) {
                options.adjustVoteCount(optionId, -1);
            }
        }

        Instant castAt = clock.instant();
        for (UUID optionId : chosen) {
            votes.save(new PollVoteEntity(pollId, optionId, voter.userId(), castAt));
            options.adjustVoteCount(optionId, 1);
        }

        // The headcount moves only when someone votes for the first time. A voter changing their mind is
        // still one voter, and incrementing here would make totalVotes count changes of mind.
        if (previous.isEmpty()) {
            polls.adjustTotalVotes(pollId, 1);
        }

        log.debug("Poll {} vote by {}: {} option(s) (previously {})",
                pollId, voter.userId(), chosen.size(), previous.size());

        return viewOf(reloaded(pollId), voter.userId(), now, true);
    }

    /**
     * Withdraws a vote entirely.
     *
     * <p>Idempotent: withdrawing when you have not voted is success. Permitted only while the poll is open —
     * after it closes the result is a published fact, and letting people remove themselves from it afterwards
     * would make a closed poll's totals keep moving.
     */
    @Transactional
    public PollView withdraw(NexoraPrincipal voter, UUID postId, UUID pollId) {
        PostEntity post = posts.findLive(postId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));
        visibility.enforce(voter, post);

        PollEntity poll = polls.findByIdForUpdate(pollId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POLL_NOT_FOUND));
        if (!poll.getPostId().equals(postId)) {
            throw NexoraException.notFound(ErrorCode.POLL_NOT_FOUND);
        }
        Instant now = clock.instant();
        if (!poll.isOpenAt(now)) {
            throw new NexoraException(ErrorCode.POLL_CLOSED);
        }

        List<UUID> previous = votes.findOptionIdsFor(pollId, voter.userId());
        if (!previous.isEmpty()) {
            votes.deleteVotesBy(pollId, voter.userId());
            for (UUID optionId : previous) {
                options.adjustVoteCount(optionId, -1);
            }
            polls.adjustTotalVotes(pollId, -1);
        }
        return viewOf(reloaded(pollId), voter.userId(), now, false);
    }

    // ------------------------------------------------------------------ hydration

    /** One poll for one viewer, or empty when the post has none. */
    @Transactional(readOnly = true)
    public Optional<PollView> forPost(UUID postId, UUID viewerId) {
        if (postId == null) {
            return Optional.empty();
        }
        return Optional.ofNullable(readSnapshots(List.of(postId), viewerId).get(postId));
    }

    /** Polls for a page of posts, in one statement regardless of page size. */
    @Transactional(readOnly = true)
    public Map<UUID, PollView> forPosts(Collection<UUID> postIds, UUID viewerId) {
        if (postIds == null || postIds.isEmpty()) {
            return Map.of();
        }
        return readSnapshots(postIds, viewerId);
    }

    private Map<UUID, PollView> readSnapshots(Collection<UUID> postIds, UUID viewerId) {
        Map<UUID, List<PollReadRow>> byPost = new LinkedHashMap<>();
        for (PollReadRow row : polls.readSnapshots(postIds, viewerId)) {
            byPost.computeIfAbsent(row.postId(), ignored -> new ArrayList<>()).add(row);
        }
        Instant now = clock.instant();
        Map<UUID, PollView> views = new LinkedHashMap<>();
        for (var entry : byPost.entrySet()) {
            List<PollReadRow> rows = entry.getValue();
            PollReadRow head = rows.getFirst();
            List<PollView.Option> optionRows = new ArrayList<>();
            List<UUID> selections = new ArrayList<>();
            for (PollReadRow row : rows) {
                if (row.optionId() != null) {
                    optionRows.add(new PollView.Option(row.optionId(), row.optionLabel(), row.voteCount()));
                    if (row.selected()) {
                        selections.add(row.optionId());
                    }
                }
            }
            views.put(entry.getKey(), assemble(head.pollId(), head.question(), head.multipleChoice(),
                    head.closesAt(), head.totalVotes(), optionRows, selections, now));
        }
        return Map.copyOf(views);
    }

    /**
     * The poll as stored now, for the response of a write that has just moved its counters.
     *
     * <p>The counters are moved by native {@code UPDATE}s so concurrent voters cannot lose each other's
     * increments, which means the entity loaded under the lock still carries the old {@code total_votes}.
     * Answering from it made a first vote report {@code totalVotes: 0} while the database said 1 — found by the
     * end-to-end suite, invisible to a mock. The updates clear the persistence context, so this read goes to the
     * database; the row lock taken by {@code findByIdForUpdate} is a database lock and survives the clear.
     */
    private PollEntity reloaded(UUID pollId) {
        return polls.findById(pollId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POLL_NOT_FOUND));
    }

    /**
     * @param votedOverride null to look the viewer's selections up, or a known value to save a query on the
     *                      path that has just written them
     */
    private PollView viewOf(PollEntity poll, UUID viewerId, Instant now, Boolean votedOverride) {
        List<PollOptionEntity> optionRows = options.findByPollIdOrdered(poll.getId());
        List<UUID> selections;
        if (viewerId == null) {
            selections = List.of();
        } else if (Boolean.FALSE.equals(votedOverride)) {
            selections = List.of();
        } else {
            selections = votes.findOptionIdsFor(poll.getId(), viewerId);
        }
        return assemble(poll, optionRows, selections, now);
    }

    private PollView assemble(PollEntity poll, List<PollOptionEntity> optionRows,
                              List<UUID> viewerSelections, Instant now) {
        List<PollView.Option> counts = optionRows.stream()
                .map(option -> new PollView.Option(option.getId(), option.getLabel(), option.getVoteCount()))
                .toList();
        return assemble(poll.getId(), poll.getQuestion(), poll.isMultipleChoice(), poll.getClosesAt(),
                poll.getTotalVotes(), counts, viewerSelections, now);
    }

    private PollView assemble(UUID pollId, String question, boolean multipleChoice, Instant closesAt,
                              int totalVotes, List<PollView.Option> counts,
                              List<UUID> viewerSelections, Instant now) {
        boolean open = closesAt.isAfter(now);
        boolean voted = !viewerSelections.isEmpty();

        // The disclosure rule, in one place. See PollView's javadoc for why it is not "always visible".
        boolean resultsVisible = voted || !open;

        List<PollView.Option> views = resultsVisible ? List.copyOf(counts) : counts.stream()
                // Null, never zero, when withheld. A client cannot mistake one for the other.
                .map(option -> new PollView.Option(option.id(), option.label(), null))
                .toList();

        // A voter can change their mind while the poll is open; keep the existing canVote contract.
        boolean canVote = open;

        return new PollView(
                pollId, question, multipleChoice, closesAt, !open, totalVotes, views,
                List.copyOf(viewerSelections), resultsVisible, canVote);
    }

    /**
     * The poll block on a create-post request.
     *
     * @param duration how long voting stays open; null means one day
     */
    public record CreatePollCommand(String question,
                                    List<String> options,
                                    boolean multipleChoice,
                                    Duration duration) {
    }
}
