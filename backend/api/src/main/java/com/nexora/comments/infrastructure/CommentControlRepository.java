package com.nexora.comments.infrastructure;

import com.nexora.comments.domain.CommentControlEntity;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Optional;
import java.util.UUID;

@Repository
public interface CommentControlRepository extends JpaRepository<CommentControlEntity, UUID> {
    /** Ensure an own preference row exists before locking the current sparse-write snapshot. */
    @Modifying
    @Query(value = "INSERT INTO comments_control(user_id) VALUES (:owner) ON CONFLICT (user_id) DO NOTHING",
            nativeQuery = true)
    int ensureRow(@Param("owner") UUID owner);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT c FROM CommentControlEntity c WHERE c.userId = :owner")
    Optional<CommentControlEntity> findForUpdate(@Param("owner") UUID owner);
}
