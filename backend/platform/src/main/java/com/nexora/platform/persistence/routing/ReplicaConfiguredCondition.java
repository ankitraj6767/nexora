package com.nexora.platform.persistence.routing;

import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.core.type.AnnotatedTypeMetadata;
import org.springframework.util.StringUtils;

/**
 * Matches when {@code nexora.datasource.replica.url} has text.
 *
 * <p>A custom condition rather than {@code @ConditionalOnProperty}, because {@code application.yml} declares the
 * key as {@code ${NEXORA_DB_REPLICA_URL:}} — present and empty when the variable is unset — and
 * {@code @ConditionalOnProperty} without {@code havingValue} matches an empty string.
 */
public class ReplicaConfiguredCondition implements Condition {

    public static final String URL_PROPERTY = "nexora.datasource.replica.url";

    @Override
    public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
        return StringUtils.hasText(context.getEnvironment().getProperty(URL_PROPERTY));
    }
}
