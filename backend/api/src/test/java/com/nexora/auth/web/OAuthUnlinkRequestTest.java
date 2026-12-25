package com.nexora.auth.web;

import com.nexora.platform.PlatformConfiguration;
import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;

class OAuthUnlinkRequestTest {
    @Test void exactTimestampAndLegacyPasswordBodyRemainCompatible() throws Exception {
        var mapper=new PlatformConfiguration().nexoraObjectMapper();
        var legacy=mapper.readValue("{\"currentPassword\":\"synthetic-test-only\"}",OAuthController.UnlinkRequest.class);
        assertThat(legacy.currentPassword()).isEqualTo("synthetic-test-only");
        assertThat(legacy.expectedLinkedAt()).isNull();
        var empty=mapper.readValue("{}",OAuthController.UnlinkRequest.class);
        assertThat(empty.currentPassword()).isNull();
        assertThat(empty.expectedLinkedAt()).isNull();
        var conditional=mapper.readValue("{\"expectedLinkedAt\":\"2026-12-01T10:00:00.123456Z\"}",
                OAuthController.UnlinkRequest.class);
        assertThat(conditional.expectedLinkedAt()).isEqualTo(Instant.parse("2026-12-01T10:00:00.123456Z"));
        assertThat(legacy.toString()).doesNotContain("synthetic-test-only");
    }
}
