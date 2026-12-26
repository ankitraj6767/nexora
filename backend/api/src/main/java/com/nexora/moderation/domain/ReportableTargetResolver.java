package com.nexora.moderation.domain;

import com.nexora.comments.api.CommentAccess;
import com.nexora.communities.api.CommunityAccess;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.messaging.api.MessageAccess;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.stories.api.StoryAccess;
import com.nexora.shortvideo.api.ShortVideoAccess;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.Locale;
import java.util.Optional;
import java.util.UUID;

/**
 * Resolves what a report is about, through the reporter's own privacy gate.
 *
 * <h2>The gate is the point of this class</h2>
 * A report on content the reporter cannot see is either a mistake or a probe. Without this check, the report
 * endpoint becomes an existence oracle: send a report for a guessed post id and a {@code 201} means the post
 * exists while a {@code 404} means it does not — which is precisely the disclosure a friends-only audience is
 * there to prevent, obtained through the one endpoint nobody thinks of as a read.
 *
 * <p>So resolution goes through the same ports every read path uses, with the reporter as the viewer. If they
 * cannot see it, they cannot report it, and the response is identical to one for a target that never existed.
 *
 * <h2>Why this lives in {@code moderation} and reaches out, rather than each module reporting in</h2>
 * The alternative is a {@code report()} method on {@code posts}, {@code comments} and {@code messaging}. That
 * would put report intake — the reason taxonomy, deduplication, triage — in three places, and the three would
 * drift. Here the intake logic is single and the only per-type knowledge is this switch.
 *
 * <h2>Unimplemented types return empty rather than throwing</h2>
 * {@code POST}, {@code PROFILE}, {@code MESSAGE}, {@code COMMENT} and {@code STORY} resolve.
 * {@code SHORT_VIDEO} is an alias for its readable companion POST, the canonical case and enforcement target.
 * {@code COMMUNITY} resolves a visible community shell, not its private contents. {@code PAGE} does not yet,
 * and answers empty — which the caller turns
 * into the same {@code 404} as a missing post. That is honest rather than convenient: from the reporter's side,
 * reporting something we cannot resolve did not work, and returning a receipt would promise them a case nobody
 * will ever see.
 *
 * <p>A message report additionally causes {@code ReportService} to open a fixed evidence window, which is the
 * only path by which message content reaches staff.
 *
 * <h2>{@code COMMENT} and {@code STORY} were the two that mattered most</h2>
 * Both were unreachable while being among the most-reported surfaces on any social platform — a comment is where
 * harassment actually happens, and a story is where it happens without a trace. The story half needed no new
 * code in {@code stories} at all: {@code StoryAccess} already existed and already named {@code moderation} as an
 * intended caller. The comment half needed a new {@code CommentAccess} port, and building it surfaced a worse
 * defect than the missing intake — see {@code comments.domain.CommentSafety}: comment reads never consulted
 * {@code ContentSafety}, so a reviewer's removal of a comment had no effect on anybody's view of it.
 */
@Component
public class ReportableTargetResolver {

    private static final Logger log = LoggerFactory.getLogger(ReportableTargetResolver.class);

    private final PostAccess posts;
    private final CommentAccess comments;
    private final StoryAccess stories;
    private final ShortVideoAccess shortVideos;
    private final MessageAccess messages;
    private final AccountDirectory accounts;
    private final PrivacyDecisionService privacy;
    private final CommunityAccess communities;

    public ReportableTargetResolver(PostAccess posts,
                                    CommentAccess comments,
                                    StoryAccess stories,
                                    ShortVideoAccess shortVideos,
                                    MessageAccess messages,
                                    AccountDirectory accounts,
                                    PrivacyDecisionService privacy,
                                    CommunityAccess communities) {
        this.posts = posts;
        this.comments = comments;
        this.stories = stories;
        this.shortVideos = shortVideos;
        this.messages = messages;
        this.accounts = accounts;
        this.privacy = privacy;
        this.communities = communities;
    }

    /**
     * Resolves a target the reporter is entitled to see.
     *
     * @return empty when the target is absent, deleted, or invisible to this reporter — all three
     *         indistinguishable to the caller, on purpose
     */
    public Optional<Target> resolveForReporter(NexoraPrincipal reporter, String rawType, UUID targetId) {
        if (rawType == null || targetId == null) {
            return Optional.empty();
        }

        String type = rawType.trim().toUpperCase(Locale.ROOT);
        return switch (type) {
            case "POST" -> resolvePost(reporter, targetId);
            case "PROFILE", "USER" -> resolveProfile(reporter, targetId);
            case "MESSAGE" -> resolveMessage(reporter, targetId);
            case "COMMENT" -> resolveComment(reporter, targetId);
            case "STORY" -> resolveStory(reporter, targetId);
            case "SHORT_VIDEO" -> resolveShortVideo(reporter, targetId);
            case "COMMUNITY" -> resolveCommunity(reporter, targetId);
            case "PAGE" -> {
                // Reachable: a client can send any of these. Empty rather than an exception, so the caller's
                // 404 is the same one an unknown post id produces and nothing distinguishes "not supported"
                // from "not there".
                log.debug("Report on unsupported target type {}; treated as unresolvable", type);
                yield Optional.empty();
            }
            default -> Optional.empty();
        };
    }

    private Optional<Target> resolveCommunity(NexoraPrincipal reporter, UUID communityId) {
        return communities.reportableShellOwner(communityId, reporter.userId())
                .map(owner -> new Target("COMMUNITY", communityId, owner,
                        accounts.findById(owner).map(ReportableTargetResolver::isMinor).orElse(false), 0, false));
    }

    /** Current owner/visibility must agree after the target + open case lock, before any report write. */
    public void requireCurrentCommunityTarget(NexoraPrincipal reporter, Target target) {
        UUID owner = communities.lockReportableShellOwner(target.id(), reporter.userId(), target.ownerId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (!owner.equals(target.ownerId())) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
    }

    private Optional<Target> resolvePost(NexoraPrincipal reporter, UUID postId) {
        return posts.resolveForActor(reporter, postId)
                .map(facts -> postTarget(postId, facts.authorId()));
    }

    /**
     * A reel and its companion post are the same moderation subject. The existing short-video read gate
     * delegates to PostAccess, so use that exact current gate, never the ungated summary's cached audience.
     * The pointer and owner must agree; an incomplete or inconsistent companion is not a reportable reel.
     * Canonicalising before intake preserves one duplicate budget, case, staff evidence and label target.
     */
    private Optional<Target> resolveShortVideo(NexoraPrincipal reporter, UUID itemId) {
        return shortVideos.summary(itemId)
                .filter(video -> itemId.equals(video.itemId()) && video.postId() != null && video.authorId() != null)
                .flatMap(video -> posts.resolveForActor(reporter, video.postId())
                        .filter(post -> video.postId().equals(post.postId()) && video.authorId().equals(post.authorId()))
                        .map(post -> postTarget(post.postId(), post.authorId())));
    }

    private Target postTarget(UUID postId, UUID authorId) {
        AccountDirectory.Account author = accounts.findById(authorId).orElse(null);
        // Impressions are left at zero. PostAccess does not expose them, and a reel's view count is not
        // the same measure as post impressions. The scorer treats zero as no signal, not low reach.
        return new Target("POST", postId, authorId, author != null && isMinor(author), 0L, false);
    }

    /**
     * Resolves a reported comment, through the reporter's own view of it.
     *
     * <p>{@code CommentAccess} applies the composite gate — the post's audience, the comment's own state under
     * the post author's controls, and any existing moderation label — so a comment on a post the reporter cannot
     * see is indistinguishable from one that never existed. That composite is exactly why this goes through a
     * port rather than being rebuilt here: a copy would have to know that a comment carries no audience of its
     * own and inherits the post's, and the way a copy gets that wrong is by being permissive.
     *
     * <p>{@code reporterIsSubject} is true when the reporter is the person the comment is aimed at, which this
     * port can answer in two ways that both matter. A reply addressed at them is the ordinary shape of
     * harassment in a thread; and a comment on <em>their own post</em> is something they are living with every
     * time they open it, unlike a bystander scrolling past. {@code TriageScorer} treats a first-person report
     * as materially more urgent, and correctly.
     */
    private Optional<Target> resolveComment(NexoraPrincipal reporter, UUID commentId) {
        return comments.resolveForReader(reporter, commentId)
                .map(facts -> {
                    AccountDirectory.Account author =
                            accounts.findById(facts.authorId()).orElse(null);
                    UUID reporterId = reporter == null || reporter.isAnonymous()
                            ? null
                            : reporter.userId();
                    boolean aimedAtReporter = reporterId != null
                            && (reporterId.equals(facts.replyToAuthorId())
                                || reporterId.equals(facts.postAuthorId()));
                    return new Target(
                            "COMMENT",
                            commentId,
                            facts.authorId(),
                            author != null && isMinor(author),
                            // Zero, like every other non-post type. A comment's reach is the post's, which
                            // PostAccess does not expose and which would misrepresent the comment anyway —
                            // a widely-seen post does not mean a widely-seen reply three levels down.
                            // TriageScorer reads zero as no signal rather than as low reach.
                            0L,
                            aimedAtReporter);
                });
    }

    /**
     * Resolves a reported story.
     *
     * <p>{@code StoryAccess} has named {@code moderation} as one of its two intended callers since it was
     * written — "moderation needs to know who authored a reported story and to withhold it" — and no such caller
     * existed. This is it.
     *
     * <p>Two gates, and the second is the one worth stating. {@link StoryAccess#summary} folds expiry into "not
     * found", so an expired story cannot be reported: there is nothing left for a reviewer to remove, and
     * opening a case whose content evaporates before anybody claims it wastes the queue that child-safety
     * reports share. {@link StoryAccess#canView} then applies the audience gate with the reporter as viewer, so
     * a close-friends story is unreportable by somebody who was never in that audience — which is the same
     * existence-oracle concern as everywhere else in this class.
     *
     * <p>A consequence worth being explicit about: stories are ephemeral, so a story reported minutes before it
     * expires will frequently be gone by the time it is reviewed. That is a real limitation of moderating
     * ephemeral content and not something this resolver can fix; {@code moderation_case_evidence} snapshots the
     * story at intake, which is what makes the case decidable afterwards.
     */
    private Optional<Target> resolveStory(NexoraPrincipal reporter, UUID storyId) {
        return stories.summary(storyId)
                .filter(summary -> stories.canView(storyId, reporter))
                .map(summary -> {
                    AccountDirectory.Account author =
                            accounts.findById(summary.authorId()).orElse(null);
                    return new Target(
                            "STORY",
                            storyId,
                            summary.authorId(),
                            author != null && isMinor(author),
                            0L,
                            // A story is broadcast rather than addressed, so there is no sense in which the
                            // reporter is its subject. A story that names somebody is a mention, and a mention
                            // report is a report on the story by whoever saw it — still a bystander here.
                            false);
                });
    }

    /**
     * Resolves a reported message, through the reporter's own conversation membership.
     *
     * <p>Membership is the gate, so a message in a conversation the reporter is not part of is indistinguishable
     * from one that does not exist — the report endpoint must not become a way to confirm that two people talk.
     *
     * <p>Note what this does <b>not</b> do: it does not read the message body, and it does not open the evidence
     * window. Resolution answers "may this person report this, and who is it about". The window is opened by
     * {@code ReportService} once the report is accepted, because opening one is a write and this method runs on
     * paths that must not have side effects.
     *
     * <p>Impressions are zero and meaningfully so: a direct message has no reach. {@code TriageScorer} treats zero
     * as no signal rather than as low reach, which is the correct reading — a message's severity comes from its
     * content and the relationship, not from an audience it never had. A group message does have bystanders, which
     * is why {@code group} is carried on {@code MessageFacts} even though the scorer does not use it yet.
     */
    private Optional<Target> resolveMessage(NexoraPrincipal reporter, UUID messageId) {
        return messages.resolveForReader(reporter, messageId)
                .map(facts -> {
                    AccountDirectory.Account sender =
                            accounts.findById(facts.senderId()).orElse(null);
                    return new Target(
                            "MESSAGE",
                            messageId,
                            facts.senderId(),
                            sender != null && isMinor(sender),
                            0L,
                            // In a one-to-one conversation the reporter is by definition the person the message was
                            // sent to, so a harassment report here is always first-person. That materially raises
                            // triage priority, and correctly: somebody reporting messages sent to them is living
                            // with it, unlike a bystander reporting a public post.
                            !facts.group());
                });
    }

    /**
     * Resolves an account report.
     *
     * <p>Uses the profile gate, so an account the reporter cannot see cannot be reported. That does mean an
     * account which has blocked the reporter cannot be reported by them — which sounds wrong and is the right
     * trade: the reporter has no visible interaction with them to report, and allowing it would let anybody
     * confirm they have been blocked by watching which reports succeed.
     */
    private Optional<Target> resolveProfile(NexoraPrincipal reporter, UUID userId) {
        if (privacy.canViewProfile(reporter, userId).isDenied()) {
            return Optional.empty();
        }
        return accounts.findById(userId)
                .map(account -> new Target(
                        "PROFILE",
                        userId,
                        userId,
                        isMinor(account),
                        0L,
                        false));
    }

    /**
     * Whether the account is in a minor age band.
     *
     * <p>Raises triage priority sharply, and is one of very few binary terms. Read from the age band rather than
     * from a birth date, so this path never touches a date of birth — the band is the derived fact, and it is
     * the only part of it moderation needs.
     */
    private static boolean isMinor(AccountDirectory.Account account) {
        NexoraPrincipal.AgeBand band = account.ageBand();
        return band != null && band.isMinor();
    }

    /**
     * What a report is about.
     *
     * @param ownerId          the account behind the target, or null for content with no resolvable author
     * @param ownerIsMinor     whether that account is in a minor age band
     * @param impressions      how widely the content has been seen. Zero when not available, which the scorer
     *                         treats as no signal rather than as low reach
     * @param reporterIsSubject whether the reporter is the person the content is about. A first-person report of
     *                          harassment differs from a bystander's, because the reporter is the one living
     *                          with it
     */
    public record Target(
            String type,
            UUID id,
            UUID ownerId,
            boolean ownerIsMinor,
            long impressions,
            boolean reporterIsSubject
    ) {
    }
}
