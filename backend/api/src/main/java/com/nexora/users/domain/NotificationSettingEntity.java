package com.nexora.users.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.Instant;
import java.util.UUID;

/**
 * The stored form of a person's notification choices.
 *
 * <h2>A document rather than a row per category</h2>
 * The same reasoning as privacy settings: the category list grows, and a table with a column per category
 * needs a migration every time the product gains a notification type. A row per category would avoid that and
 * cost a join and an N-row read on a path that runs on every notification write.
 *
 * <p>The cost of the document is that it cannot be queried — "how many people have muted reactions" is a
 * table scan. That is the right trade for something read by primary key on a hot path and analysed rarely.
 *
 * <h2>The row does not exist until somebody changes something</h2>
 * A new account has no row and gets {@code NotificationPreferences.defaults()}. Pre-creating one per
 * registration would write a table of identical documents, and the absence carries real information: it means
 * this person has never opened the settings screen, which is different from having chosen the defaults.
 */
@Entity
@Table(name = "users_notification_setting")
public class NotificationSettingEntity {

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    /**
     * The preference document.
     *
     * <p>Written with an explicit {@code ::jsonb} cast by
     * {@link com.nexora.users.infrastructure.NotificationSettingStore} rather than by Hibernate, which is why the
     * field is {@code insertable = false, updatable = false}.
     *
     * <p>{@link JdbcTypeCode} is nevertheless required, and its absence is what stopped the application booting.
     * Marking a field non-insertable removes it from Hibernate's <em>write</em> statements; it does not remove it
     * from schema validation. Hibernate still resolved a bare {@code String} to {@code varchar(255)}, compared that
     * against the actual {@code jsonb}, and refused to build the {@code SessionFactory} —
     * <em>"wrong column type encountered in column [preferences]"</em> — which fails every request rather than just
     * the writes the JDBC store was added to avoid.
     *
     * <p>Third occurrence of this family in the codebase: {@code moderation_decision.content_refs} and
     * {@code moderation_appeal.evidence_refs} were the first two. The lesson that keeps having to be relearned is
     * that a {@code jsonb} column needs its type declared even when nothing maps through it for writing.
     */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "preferences", nullable = false, columnDefinition = "jsonb",
            insertable = false, updatable = false)
    private String preferences;

    @Column(name = "preview_mode", nullable = false, length = 16, insertable = false, updatable = false)
    private String previewMode;

    @Column(name = "quiet_hours_start", insertable = false, updatable = false)
    private Short quietHoursStart;

    @Column(name = "quiet_hours_end", insertable = false, updatable = false)
    private Short quietHoursEnd;

    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    protected NotificationSettingEntity() {
        // JPA
    }

    public UUID getUserId() {
        return userId;
    }

    public String getPreferences() {
        return preferences;
    }

    public String getPreviewMode() {
        return previewMode;
    }

    public Integer getQuietHoursStart() {
        return quietHoursStart == null ? null : quietHoursStart.intValue();
    }

    public Integer getQuietHoursEnd() {
        return quietHoursEnd == null ? null : quietHoursEnd.intValue();
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    @Override
    public String toString() {
        return "NotificationSettingEntity[userId=%s, preview=%s, updatedAt=%s]"
                .formatted(userId, previewMode, updatedAt);
    }
}
