package com.nexora.comments.infrastructure;

import com.nexora.comments.domain.CommentControlEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.UUID;

@Repository
public interface CommentControlRepository extends JpaRepository<CommentControlEntity, UUID> {
}
