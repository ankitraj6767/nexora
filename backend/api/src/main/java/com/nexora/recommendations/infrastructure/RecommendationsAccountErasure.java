package com.nexora.recommendations.infrastructure;

import com.nexora.platform.account.AccountErasure;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Erases the account's recommendation cache, its feedback, and every suggestion of it to anybody else.
 *
 * <h2>Both directions, and the second is the one that matters</h2>
 * Deleting the account's own candidate rows is obvious. Deleting the rows where it is the <em>candidate</em> — the
 * cached suggestion of this person sitting in other people's sets — is the half that is easy to miss and is the one
 * with a visible consequence: without it, an erased account keeps being suggested to strangers for up to a day,
 * complete with "3 mutual friends".
 *
 * <p>Both are done by targeted delete on this module's own tables rather than through {@code TableEraser}, because
 * the candidate-side delete is keyed on a column the eraser's owner-column model does not describe: it is not "rows
 * about this user" in the usual sense, it is "rows recommending this user to somebody else".
 *
 * <h2>No export participant, deliberately</h2>
 * There is no {@code RecommendationsAccountExport}, and {@code AccountExportCoverage} will name this module as
 * erase-only. That is the correct asymmetry rather than an oversight, and it matches {@code feed}: a candidate set is
 * a derived cache of other people's accounts, not a record about the person, and exporting it would hand somebody a
 * list of strangers the system had lined up to suggest. The dismissals are the only part that is genuinely the
 * person's own statement, and they are meaningful only as suppression — a list of "accounts you said no to" is not
 * something anybody has asked for and is a list of third parties.
 */
@Component
public class RecommendationsAccountErasure implements AccountErasure {

    private static final Logger log = LoggerFactory.getLogger(RecommendationsAccountErasure.class);

    private final CandidateRepository candidates;
    private final ImpressionRepository impressions;

    public RecommendationsAccountErasure(CandidateRepository candidates,
                                         ImpressionRepository impressions) {
        this.candidates = candidates;
        this.impressions = impressions;
    }

    @Override
    public String participantName() {
        return "recommendations";
    }

    /** Derived state, alongside feed, notifications and search. */
    @Override
    public int order() {
        return ORDER_DERIVED;
    }

    @Override
    public Set<String> tablesCovered() {
        // recommendations_feature is declared even though nothing writes it. The coverage report compares this
        // against the live schema, and an undeclared table with a user_id column would be named as a gap — which
        // would be a true statement about the schema and a misleading one about the risk, since the table is empty.
        return Set.of("recommendations_candidate", "recommendations_impression",
                "recommendations_feature");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;

        // The account's own sets and feedback.
        removed += candidates.deleteByUser(userId);
        removed += impressions.deleteByUser(userId);

        // Suggestions *of* this account, in anybody's set. See the class comment — this is the half with a visible
        // consequence if it is skipped.
        removed += candidates.deleteByCandidate(userId);
        removed += impressions.deleteByCandidate(userId);

        log.info("Recommendations erasure removed {} row(s) for {}", removed, userId);
        return Result.of(removed, List.of());
    }
}
