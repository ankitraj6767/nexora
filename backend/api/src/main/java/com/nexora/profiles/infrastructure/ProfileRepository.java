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

    /** Batch hydration for list surfaces. One query per page. */
    @Query("SELECT p FROM ProfileEntity p WHERE p.userId IN :userIds")
    List<ProfileEntity> findAllByUserIdIn(@Param("userIds") Collection<UUID> userIds);
}
