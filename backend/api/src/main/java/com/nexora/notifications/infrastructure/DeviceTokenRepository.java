package com.nexora.notifications.infrastructure;

import com.nexora.notifications.domain.DeviceTokenEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface DeviceTokenRepository extends JpaRepository<DeviceTokenEntity, UUID> {

    Optional<DeviceTokenEntity> findByToken(String token);

    @Query("SELECT t FROM DeviceTokenEntity t WHERE t.userId = :userId AND t.disabledAt IS NULL "
            + "ORDER BY t.createdAt DESC")
    List<DeviceTokenEntity> findActiveForUser(@Param("userId") UUID userId);

    @Query("SELECT count(t) FROM DeviceTokenEntity t WHERE t.userId = :userId AND t.disabledAt IS NULL")
    long countActiveForUser(@Param("userId") UUID userId);
}
