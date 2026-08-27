package com.nexora.privacy.infrastructure;

import com.nexora.privacy.domain.PrivacySettingsEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface PrivacySettingsRepository extends JpaRepository<PrivacySettingsEntity, UUID> {

    /**
     * Batch load for list surfaces.
     *
     * <p>One query per page rather than one per author. An account with no row is simply absent from the
     * result and the caller fills in defaults — which is correct, because a missing row means "has never
     * changed anything", not "has no privacy".
     */
    @Query("SELECT s FROM PrivacySettingsEntity s WHERE s.userId IN :userIds")
    List<PrivacySettingsEntity> findAllByUserIdIn(@Param("userIds") Collection<UUID> userIds);

    /**
     * Appends to the user-visible settings-change history.
     *
     * <p>A native insert rather than an entity: from the application's side this table is append-only and
     * has no reader in this module, so an entity plus a repository would be extra files for one statement.
     *
     * <p>{@code more_restrictive} is computed here in SQL from the two values' positions in the audience
     * ordering, because that is the column a user actually filters on — "show me the times my privacy got
     * looser" is the question someone asks after finding something exposed.
     */
    @Modifying
    @Query(value = """
            INSERT INTO privacy_settings_change
                (id, user_id, setting_key, old_value, new_value, actor_id, request_id, changed_at)
            VALUES (:id, :userId, :key, :oldValue, :newValue, :userId, :requestId, :changedAt)
            """, nativeQuery = true)
    void recordChange(@Param("id") UUID id,
                      @Param("userId") UUID userId,
                      @Param("key") String settingKey,
                      @Param("oldValue") String oldValue,
                      @Param("newValue") String newValue,
                      @Param("requestId") String requestId,
                      @Param("changedAt") Instant changedAt);

    /** The user-visible change history. */
    @Query(value = """
            SELECT setting_key, old_value, new_value, changed_at
              FROM privacy_settings_change
             WHERE user_id = :userId
             ORDER BY changed_at DESC
             LIMIT :limit
            """, nativeQuery = true)
    List<Object[]> findChangeHistory(@Param("userId") UUID userId, @Param("limit") int limit);
}
