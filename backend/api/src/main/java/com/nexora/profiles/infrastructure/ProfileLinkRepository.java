package com.nexora.profiles.infrastructure;

import com.nexora.profiles.domain.ProfileLinkEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.UUID;

@Repository
public interface ProfileLinkRepository extends JpaRepository<ProfileLinkEntity, UUID> {

    /** In display order. Served by {@code profiles_link_user_idx (user_id, sort_order)}. */
    List<ProfileLinkEntity> findByUserIdOrderBySortOrderAsc(UUID userId);

    /**
     * Removes every link of one account, immediately rather than at flush. The replacement rows are inserted after
     * it, and Hibernate orders a flush's inserts before its deletes, which would collide on
     * {@code profiles_link_user_sort_uidx} (V1074).
     */
    @Modifying(flushAutomatically = true, clearAutomatically = false)
    @Query("DELETE FROM ProfileLinkEntity l WHERE l.userId = :userId")
    int deleteAllOfUser(@Param("userId") UUID userId);
}
