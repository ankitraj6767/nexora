package com.nexora.messaging.infrastructure;

import com.nexora.messaging.domain.ConversationReportEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.UUID;

@Repository
public interface ConversationReportRepository extends JpaRepository<ConversationReportEntity, UUID> {

    @Query("""
            SELECT r FROM ConversationReportEntity r
             WHERE r.reporterId = :reporterId
             ORDER BY r.createdAt DESC
            """)
    List<ConversationReportEntity> findByReporter(@Param("reporterId") UUID reporterId, Limit limit);

    @Query("SELECT r FROM ConversationReportEntity r WHERE r.caseId = :caseId")
    List<ConversationReportEntity> findByCase(@Param("caseId") UUID caseId);

    /**
     * Whether this reporter already has an open report on this conversation.
     *
     * <p>Deduplication at intake. Somebody being harassed reports repeatedly, and each report would otherwise
     * open a fresh evidence window — which both multiplies the reviewer's work and, more importantly, widens
     * staff access to the conversation once per tap. One window per reporter per conversation is the bound.
     */
    @Query("""
            SELECT COUNT(r) > 0 FROM ConversationReportEntity r
             WHERE r.conversationId = :conversationId AND r.reporterId = :reporterId
            """)
    boolean existsForReporter(@Param("conversationId") UUID conversationId,
                              @Param("reporterId") UUID reporterId);
}
