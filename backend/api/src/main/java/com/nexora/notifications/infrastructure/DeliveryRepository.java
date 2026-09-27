package com.nexora.notifications.infrastructure;

import com.nexora.notifications.domain.DeliveryEntity;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.QueryHints;
import org.springframework.data.repository.query.Param;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

public interface DeliveryRepository extends JpaRepository<DeliveryEntity, UUID> {

    /**
     * Due work, claimed with {@code SKIP LOCKED} so several worker instances divide the queue rather than all
     * blocking on the first one's rows. Served by {@code notifications_delivery_pending_idx}.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@jakarta.persistence.QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("SELECT d FROM DeliveryEntity d WHERE d.status = 'PENDING' AND d.nextAttemptAt <= :now "
            + "ORDER BY d.nextAttemptAt")
    List<DeliveryEntity> claimDue(@Param("now") Instant now, Limit limit);

    @Query("SELECT d FROM DeliveryEntity d WHERE d.notificationId = :notificationId")
    List<DeliveryEntity> findForNotification(@Param("notificationId") UUID notificationId);

    /** Retention: finished rows older than the cutoff. Pending rows are never swept. */
    @Modifying
    @Query("DELETE FROM DeliveryEntity d WHERE d.status <> 'PENDING' AND d.createdAt < :cutoff")
    int deleteFinishedBefore(@Param("cutoff") Instant cutoff);
}
