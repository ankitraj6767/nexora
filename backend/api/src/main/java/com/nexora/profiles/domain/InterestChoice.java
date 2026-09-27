package com.nexora.profiles.domain;

import java.time.Instant;
import java.util.UUID;

/**
 * One interest an account chose, with the topic it names.
 *
 * @param source {@code EXPLICIT} for a topic the account picked. {@code DERIVED} is reserved by the schema for
 *               inferred interests and nothing writes it today
 */
public record InterestChoice(UUID topicId, String key, String category, String source, Instant createdAt) {
}
