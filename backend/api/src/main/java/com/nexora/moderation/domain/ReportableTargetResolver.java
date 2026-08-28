package com.nexora.moderation.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.privacy.api.PrivacyDecisionService;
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
 * A report on a message or a story resolves to nothing today because those modules do not exist. The caller
 * turns that into the same {@code 404} as a missing post, which is honest: from the reporter's side, reporting
 * something we cannot resolve did not work, and pretending otherwise would give them a receipt for a case
 * nobody will ever see.
 */
@Component
public class ReportableTargetResolver {

    private static final Logger log = LoggerFactory.getLogger(ReportableTargetResolver.class);

    private final PostAccess posts;
    private final AccountDirectory accounts;
    private final PrivacyDecisionService privacy;

    public ReportableTargetResolver(PostAccess posts,
                                    AccountDirectory accounts,
                                    PrivacyDecisionService privacy) {
        this.posts = posts;
        this.accounts = accounts;
        this.privacy = privacy;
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
            case "COMMENT", "MESSAGE", "STORY", "SHORT_VIDEO", "COMMUNITY", "PAGE" -> {
                // Reachable: a client can send any of these. Empty rather than an exception, so the caller's
                // 404 is the same one an unknown post id produces and nothing distinguishes "not supported"
                // from "not there".
                log.debug("Report on unsupported target type {}; treated as unresolvable", type);
                yield Optional.empty();
            }
            default -> Optional.empty();
        };
    }

    private Optional<Target> resolvePost(NexoraPrincipal reporter, UUID postId) {
        return posts.resolveForActor(reporter, postId)
                .map(facts -> {
                    AccountDirectory.Account author =
                            accounts.findById(facts.authorId()).orElse(null);
                    return new Target(
                            "POST",
                            postId,
                            facts.authorId(),
                            author != null && isMinor(author),
                            // Impressions are left at zero. The count lives on posts_post and PostAccess does
                            // not expose it; adding it to the port for a triage term worth 8% would widen a
                            // boundary for very little. The score is honest without it — see TriageScorer.
                            0L,
                            false);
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
