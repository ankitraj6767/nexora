package com.nexora.pages.infrastructure;

import com.nexora.pages.domain.VerificationRequestEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface VerificationRequestRepository
        extends JpaRepository<VerificationRequestEntity, UUID> {

    @Query("SELECT v FROM VerificationRequestEntity v "
            + "WHERE v.pageId = :pageId AND v.state = 'PENDING'")
    Optional<VerificationRequestEntity> findPending(@Param("pageId") UUID pageId);

    @Query("SELECT v FROM VerificationRequestEntity v WHERE v.pageId = :pageId "
            + "ORDER BY v.createdAt DESC")
    List<VerificationRequestEntity> findByPage(@Param("pageId") UUID pageId, Limit limit);

    /**
     * The staff queue, oldest first.
     *
     * <p>Oldest-first is the only defensible order for a review queue: newest-first means a request submitted
     * during a busy week is never reached, which is indistinguishable from being ignored. Matches
     * {@code pages_verification_request_queue_idx}, which is partial on {@code state = 'PENDING'}.
     */
    @Query("SELECT v FROM VerificationRequestEntity v WHERE v.state = 'PENDING' "
            + "ORDER BY v.createdAt ASC")
    List<VerificationRequestEntity> findQueue(Limit limit);
}
