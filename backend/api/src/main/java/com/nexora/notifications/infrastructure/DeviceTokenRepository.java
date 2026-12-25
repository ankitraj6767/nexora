package com.nexora.notifications.infrastructure;

import com.nexora.notifications.domain.DeviceTokenEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface DeviceTokenRepository extends JpaRepository<DeviceTokenEntity, UUID> {

    Optional<DeviceTokenEntity> findByToken(String token);

    /** Existing install registration is serialized with delivery and unregister. */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT t FROM DeviceTokenEntity t WHERE t.token = :token")
    Optional<DeviceTokenEntity> findByTokenForUpdate(@Param("token") String token);

    /** A concurrent first registration is one device row, not a failed duplicate insertion. */
    @org.springframework.data.jpa.repository.Modifying
    @Query(value = """
            INSERT INTO notifications_device_token (id,user_id,token,provider,platform,device_id_hash,app_version,created_at)
             VALUES (:id,:userId,:token,:provider,:platform,:deviceHash,:version,:now)
             ON CONFLICT (token) DO NOTHING
            """, nativeQuery = true)
    int insertIfAbsent(@Param("id") UUID id, @Param("userId") UUID userId, @Param("token") String token,
                       @Param("provider") String provider, @Param("platform") String platform,
                       @Param("deviceHash") byte[] deviceHash, @Param("version") String version, @Param("now") Instant now);

    /** Remove only the caller's currently-owned install in one statement. */
    @org.springframework.data.jpa.repository.Modifying
    @Query("DELETE FROM DeviceTokenEntity t WHERE t.token = :token AND t.userId = :userId")
    int deleteOwnToken(@Param("token") String token, @Param("userId") UUID userId);

    /**
     * Current active owner rows read just before delivery. Holding these rows through the ordinary
     * provider transaction serializes account moves and outcome bookkeeping, with a stable lock order.
     */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT t FROM DeviceTokenEntity t WHERE t.userId = :userId AND t.disabledAt IS NULL ORDER BY t.id ASC")
    List<DeviceTokenEntity> findActiveForDelivery(@Param("userId") UUID userId);


    @Query("SELECT t FROM DeviceTokenEntity t WHERE t.userId = :userId AND t.disabledAt IS NULL "
            + "ORDER BY t.createdAt DESC")
    List<DeviceTokenEntity> findActiveForUser(@Param("userId") UUID userId);

    @Query("SELECT count(t) FROM DeviceTokenEntity t WHERE t.userId = :userId AND t.disabledAt IS NULL")
    long countActiveForUser(@Param("userId") UUID userId);
}
