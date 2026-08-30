package com.nexora.privacy.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Erases privacy settings and consent records — with one deliberate retention.
 *
 * <h2>The consent record is kept for a year, and this is the uncomfortable one</h2>
 * {@code privacy_consent_record} is the evidence that a specific consent was given or withdrawn at a specific
 * time. It is also the only thing that can answer "did you have a lawful basis for processing this person's data
 * last March", which is a question that can be asked after the account is gone and which cannot be answered by
 * anything else.
 *
 * <p>Keeping it is a real tension: it is personal data retained against an erasure request. It is retained because
 * a consent ledger that is destroyed on request is a ledger that proves nothing — the one case where you need it
 * is a dispute with the person who asked for it to be deleted. Twelve months, then it goes.
 *
 * <p>What makes this defensible rather than a convenient excuse is that it is <em>named</em>. The retention is
 * returned to the saga, recorded on the deletion request, and reported to the person: "we kept your consent
 * history until March next year, because it is our record of the permissions you gave us." A retention somebody
 * can read and challenge is a different thing from one they never hear about.
 *
 * <h2>The settings themselves are erased outright</h2>
 * {@code privacy_settings} and its change history describe preferences that only matter while there is an account
 * to apply them to. The change log is a record of what somebody chose to hide and when, which is exactly the sort
 * of thing that should not outlive them.
 */
@Component
public class PrivacyAccountErasure implements AccountErasure {

    /**
     * How long the consent ledger survives an erasure.
     *
     * <p>Twelve months. Long enough to answer a complaint about processing that happened before the deletion,
     * short enough that it is a retention period rather than a permanent copy. Nothing in the schema enforces
     * this — {@code privacy_consent_record} has no expiry column — so the sweep that honours it does not exist
     * yet, and the date returned to the person is a commitment we have made and not yet automated. Recorded in
     * {@code TODO.md}.
     */
    private static final int CONSENT_RETENTION_MONTHS = 12;

    private final TableEraser eraser;
    private final Clock clock;

    public PrivacyAccountErasure(TableEraser eraser, Clock clock) {
        this.eraser = eraser;
        this.clock = clock;
    }

    @Override
    public String participantName() {
        return "privacy";
    }

    @Override
    public int order() {
        return ORDER_SETTINGS;
    }

    @Override
    public Set<String> tablesCovered() {
        // privacy_consent_record is listed because this participant is the one that decides its fate, even
        // though the decision is to keep it. Leaving it out would make the coverage audit report it as a table
        // nobody has considered, which is the opposite of the truth.
        return Set.of("privacy_settings", "privacy_settings_change", "privacy_consent_record");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;
        removed += eraser.eraseBy("privacy_settings_change", "user_id", userId);
        removed += eraser.eraseBy("privacy_settings", "user_id", userId);

        // A staff member's id can appear as the actor on somebody else's settings change. Cleared rather than
        // deleted: the change happened, and removing the row would erase a record of an action taken on another
        // person's account.
        removed += eraser.nullifyBy("privacy_settings_change", "actor_id", userId);

        long consentRows = eraser.countBy("privacy_consent_record", "user_id", userId);
        if (consentRows == 0) {
            return Result.of(removed);
        }

        return Result.of(removed, List.of(new Retention(
                "Your consent history (%d record%s)".formatted(
                        consentRows, consentRows == 1 ? "" : "s"),
                "It is our record of the permissions you gave us and when. We keep it for "
                        + CONSENT_RETENTION_MONTHS + " months so we can answer questions about how your data "
                        + "was used before you asked us to delete it.",
                clock.instant().plus(CONSENT_RETENTION_MONTHS * 30L, ChronoUnit.DAYS))));
    }
}
