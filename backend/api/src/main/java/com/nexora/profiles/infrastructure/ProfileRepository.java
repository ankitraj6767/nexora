package com.nexora.profiles.infrastructure;

import com.nexora.profiles.domain.ProfileEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface ProfileRepository extends JpaRepository<ProfileEntity, UUID> {

    /** Serializes one owner's sparse profile edits, including initialization of the optional row. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(
                concat('nexora:profiles:edit:v1:', CAST(:userId AS text)), 0))
            """, nativeQuery = true)
    Integer lockEdit(@Param("userId") UUID userId);

    /** Batch hydration for list surfaces. One query per page. */
    @Query("SELECT p FROM ProfileEntity p WHERE p.userId IN :userIds")
    List<ProfileEntity> findAllByUserIdIn(@Param("userIds") Collection<UUID> userIds);
}
