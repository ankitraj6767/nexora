package com.nexora.messaging.infrastructure;

import com.nexora.messaging.domain.ConversationEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface ConversationRepository extends JpaRepository<ConversationEntity, UUID> {

    /**
     * Finds an existing direct conversation by its canonical pair key.
     *
     * <p>The lookup that makes "message this person" idempotent. Backed by
     * {@code messaging_conversation_direct_key_unique}, a partial unique index on non-null keys — so a concurrent
     * second create fails on the constraint rather than succeeding, and the caller retries this read.
     */
    @Query("SELECT c FROM ConversationEntity c WHERE c.directKey = :directKey")
    Optional<ConversationEntity> findByDirectKey(@Param("directKey") String directKey);

    @Query("SELECT c FROM ConversationEntity c WHERE c.id IN :ids")
    List<ConversationEntity> findAllByIdIn(@Param("ids") Collection<UUID> ids);
}
