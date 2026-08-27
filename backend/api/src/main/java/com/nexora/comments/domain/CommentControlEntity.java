package com.nexora.comments.domain;

import com.nexora.privacy.api.PrivacyLevel;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.Instant;
import java.util.Locale;
import java.util.UUID;

/**
 * One account's comment controls, applying to every post they write.
 *
 * <h2>Per author, not per post</h2>
 * A user who is being harassed needs one switch that covers everything they have ever posted, not a setting
 * to change on each of two hundred posts. Per-post overrides can be added later; per-author is the shape that
 * is actually usable during the situation the control exists for.
 *
 * <h2>{@code holdForReviewFrom} names who is TRUSTED, not who is held</h2>
 * The value is the widest audience allowed to comment <em>without</em> review, so {@code NO_ONE} means nobody
 * is held and {@code EVERYONE} would hold nothing either — the field only bites for the middle values. That
 * is genuinely confusing read as an enum, which is why the interface phrases it as "hold comments from people
 * outside your friends" and never shows the value. The naming is inherited from the column; the comment is
 * here so the next reader does not invert it.
 */
@Entity
@Table(name = "comments_control")
public class CommentControlEntity {

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "who_can_comment", nullable = false, length = 24)
    private String whoCanComment = PrivacyLevel.EVERYONE.name();

    @Column(name = "hold_for_review_from", nullable = false, length = 24)
    private String holdForReviewFrom = PrivacyLevel.NO_ONE.name();

    /**
     * Case-insensitive substring blocks, applied to the comment body.
     *
     * <p>Matched as plain substrings after case folding — never as regular expressions. A user-supplied regex
     * would be a denial-of-service primitive the user controls, and a keyword list is what people actually
     * want anyway.
     */
    @Column(name = "blocked_keywords", nullable = false, columnDefinition = "text[]")
    @JdbcTypeCode(SqlTypes.ARRAY)
    private String[] blockedKeywords = new String[0];

    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    protected CommentControlEntity() {
        // JPA
    }

    public CommentControlEntity(UUID userId) {
        this.userId = userId;
    }

    /** The defaults for an account with no stored row. Open, because most accounts are not under attack. */
    public static CommentControlEntity defaults(UUID userId) {
        return new CommentControlEntity(userId);
    }

    public void update(PrivacyLevel newWhoCanComment, PrivacyLevel newHoldFrom,
                       String[] newKeywords) {
        if (newWhoCanComment != null) {
            this.whoCanComment = newWhoCanComment.name();
        }
        if (newHoldFrom != null) {
            this.holdForReviewFrom = newHoldFrom.name();
        }
        if (newKeywords != null) {
            this.blockedKeywords = java.util.Arrays.stream(newKeywords)
                    .filter(keyword -> keyword != null && !keyword.isBlank())
                    .map(keyword -> keyword.strip().toLowerCase(Locale.ROOT))
                    .distinct()
                    .limit(100)
                    .toArray(String[]::new);
        }
    }

    /**
     * Whether a body trips the keyword list.
     *
     * <p>Folds the body once and scans for each keyword. Linear in body length times keyword count, with the
     * keyword count capped at 100 — so the worst case is bounded and there is no backtracking to exploit.
     */
    public boolean tripsKeyword(String body) {
        if (body == null || blockedKeywords.length == 0) {
            return false;
        }
        String folded = body.toLowerCase(Locale.ROOT);
        for (String keyword : blockedKeywords) {
            if (folded.contains(keyword)) {
                return true;
            }
        }
        return false;
    }

    public UUID getUserId() {
        return userId;
    }

    public PrivacyLevel getWhoCanComment() {
        return PrivacyLevel.valueOf(whoCanComment);
    }

    public PrivacyLevel getHoldForReviewFrom() {
        return PrivacyLevel.valueOf(holdForReviewFrom);
    }

    public String[] getBlockedKeywords() {
        return blockedKeywords.clone();
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }
}
