package com.nexora.identity.infrastructure;

import com.nexora.identity.domain.ReservedHandleEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface ReservedHandleRepository extends JpaRepository<ReservedHandleEntity, String> {

    boolean existsByHandle(String handle);
}
