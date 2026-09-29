package com.nexora.identity.infrastructure;

import com.nexora.identity.domain.UserRoleEntity;
import com.nexora.platform.security.Role;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Repository
public interface UserRoleRepository extends JpaRepository<UserRoleEntity, UUID> {

    /**
     * The roles that are live right now.
     *
     * <p>Filtering expiry in the query rather than in Java is deliberate: this is called on every
     * authenticated request, and an expired grant that is filtered at the call site is an expired grant
     * that some other call site will forget to filter.
     */
    @Query("""
            SELECT r FROM UserRoleEntity r
             WHERE r.userId = :userId
               AND (r.expiresAt IS NULL OR r.expiresAt > :now)
            """)
    List<UserRoleEntity> findActiveByUserId(@Param("userId") UUID userId,
                                            @Param("now") Instant now);

    List<UserRoleEntity> findByUserId(UUID userId);

    /** Live grants of the given roles across a batch of accounts, for {@code AccountDirectory#professionalKinds}. */
    @Query("""
            SELECT r FROM UserRoleEntity r
             WHERE r.userId IN :userIds
               AND r.role IN :roles
               AND (r.expiresAt IS NULL OR r.expiresAt > :now)
            """)
    List<UserRoleEntity> findActiveGrants(@Param("userIds") java.util.Collection<UUID> userIds,
                                          @Param("roles") java.util.Collection<Role> roles,
                                          @Param("now") Instant now);

    boolean existsByUserIdAndRole(UUID userId, Role role);

    void deleteByUserIdAndRole(UUID userId, Role role);

    /** Staff roster for the access review. Excludes {@code USER}, which every account holds. */
    @Query("SELECT r FROM UserRoleEntity r WHERE r.role <> com.nexora.platform.security.Role.USER")
    List<UserRoleEntity> findAllPrivilegedGrants();

    /** Grants due to expire, so the principal cache can be invalidated as they lapse. */
    @Query("""
            SELECT r FROM UserRoleEntity r
             WHERE r.expiresAt IS NOT NULL
               AND r.expiresAt BETWEEN :from AND :to
            """)
    List<UserRoleEntity> findExpiringBetween(@Param("from") Instant from, @Param("to") Instant to);
}
