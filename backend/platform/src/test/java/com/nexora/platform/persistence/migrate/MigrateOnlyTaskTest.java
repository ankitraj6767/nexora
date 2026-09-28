package com.nexora.platform.persistence.migrate;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.stereotype.Component;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("migrate task: invocation")
class MigrateOnlyTaskTest {

    @Test
    @DisplayName("requested by the flag, the flag=true form, or NEXORA_MIGRATE_ONLY=true — and nothing else")
    void requested() {
        assertThat(MigrateOnlyTask.requested(new String[]{"--nexora.migrate-only"}, Map.of())).isTrue();
        assertThat(MigrateOnlyTask.requested(new String[]{"--nexora.migrate-only=true"}, Map.of())).isTrue();
        assertThat(MigrateOnlyTask.requested(new String[]{}, Map.of("NEXORA_MIGRATE_ONLY", " TRUE "))).isTrue();

        assertThat(MigrateOnlyTask.requested(new String[]{}, Map.of())).isFalse();
        assertThat(MigrateOnlyTask.requested(null, null)).isFalse();
        assertThat(MigrateOnlyTask.requested(new String[]{"--nexora.migrate-only=false"}, Map.of())).isFalse();
        assertThat(MigrateOnlyTask.requested(new String[]{"--server.port=0"}, Map.of("NEXORA_MIGRATE_ONLY", "no")))
                .isFalse();
    }

    @Test
    @DisplayName("the flag is stripped before Spring sees the arguments; everything else passes through")
    void stripsFlag() {
        assertThat(MigrateOnlyTask.withoutFlag(new String[]{"--nexora.migrate-only", "--spring.flyway.user=x",
                "--nexora.migrate-only=true"})).containsExactly("--spring.flyway.user=x");
    }

    @Test
    @DisplayName("not a component, so the platform component scan never imports Flyway through it")
    void notScanned() {
        assertThat(MigrateOnlyTask.class.isAnnotationPresent(Component.class)).isFalse();
        assertThat(MigrateOnlyTask.class.isAnnotationPresent(
                org.springframework.context.annotation.Configuration.class)).isFalse();
    }
}
