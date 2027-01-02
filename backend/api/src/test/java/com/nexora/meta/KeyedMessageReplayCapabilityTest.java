package com.nexora.meta;

import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Clock;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class KeyedMessageReplayCapabilityTest {
    @Test void exactEnvironmentSwitchDefaultsOffAndExplicitTrueStartsTheProbe() {
        var jdbc=mock(JdbcTemplate.class);
        when(jdbc.queryForObject(anyString(),eq(Boolean.class))).thenReturn(true);
        try (var context=new org.springframework.context.annotation.AnnotationConfigApplicationContext()) {
            var sources=context.getEnvironment().getPropertySources();
            sources.remove(org.springframework.core.env.StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
            sources.remove(org.springframework.core.env.StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
            context.registerBean(JdbcTemplate.class,() -> jdbc);
            context.register(KeyedMessageReplayCapability.class);
            context.refresh();
            assertThat(context.getBean(KeyedMessageReplayCapability.class).available()).isFalse();
        }
        verify(jdbc,never()).queryForObject(anyString(),eq(Boolean.class));
        try (var context=new org.springframework.context.annotation.AnnotationConfigApplicationContext()) {
            context.getEnvironment().getPropertySources().addFirst(new org.springframework.core.env.MapPropertySource(
                    "fixture",java.util.Map.of("NEXORA_KEYED_MESSAGE_REPLAY_ENABLED","true")));
            context.registerBean(JdbcTemplate.class,() -> jdbc);
            context.register(KeyedMessageReplayCapability.class);
            context.refresh();
            assertThat(context.getBean(KeyedMessageReplayCapability.class).available()).isTrue();
        }
        verify(jdbc,times(1)).queryForObject(anyString(),eq(Boolean.class));
    }

    @Test void defaultOffDoesNotProbeAndCannotBeEnabledBySchemaAlone() {
        var jdbc=mock(JdbcTemplate.class);
        var capability=new KeyedMessageReplayCapability(false,jdbc);
        assertThat(capability.available()).isFalse();
        assertThat(controller(capability).config().getBody().capabilities().keyedMessageReplay()).isFalse();
        verifyNoInteractions(jdbc);
    }

    @Test void optInStillFailsClosedOnMissingSchemaOrDatabaseFailure() {
        var missing=mock(JdbcTemplate.class);
        when(missing.queryForObject(anyString(),eq(Boolean.class))).thenReturn(false);
        assertThat(new KeyedMessageReplayCapability(true,missing).available()).isFalse();
        var unavailable=mock(JdbcTemplate.class);
        when(unavailable.queryForObject(anyString(),eq(Boolean.class))).thenThrow(new DataAccessResourceFailureException("fixture"));
        assertThat(new KeyedMessageReplayCapability(true,unavailable).available()).isFalse();
    }

    @Test void exactBooleanIsSerializedAndRepeatedConfigReadsDoNotProbeAgain() throws Exception {
        var jdbc=mock(JdbcTemplate.class);
        when(jdbc.queryForObject(anyString(),eq(Boolean.class))).thenReturn(true);
        var capability=new KeyedMessageReplayCapability(true,jdbc);
        var controller=controller(capability);
        var mapper=new PlatformConfiguration().nexoraObjectMapper();
        var first=mapper.valueToTree(controller.config().getBody());
        var second=mapper.valueToTree(controller.config().getBody());
        assertThat(first.path("capabilities").path("keyedMessageReplay").isBoolean()).isTrue();
        assertThat(first.path("capabilities").path("keyedMessageReplay").booleanValue()).isTrue();
        assertThat(second.path("capabilities").path("keyedMessageReplay").booleanValue()).isTrue();
        verify(jdbc,times(1)).queryForObject(anyString(),eq(Boolean.class));
        verifyNoMoreInteractions(jdbc);
    }

    @Test void keyedTextPostCreateRemainsAnIndependentExactBoolean() {
        var mapper = new PlatformConfiguration().nexoraObjectMapper();
        var message = new KeyedMessageReplayCapability(false, mock(JdbcTemplate.class));
        var off = mapper.valueToTree(controller(message, () -> false).config().getBody());
        var on = mapper.valueToTree(controller(message, () -> true).config().getBody());
        assertThat(off.path("capabilities").path("keyedTextPostCreate").isBoolean()).isTrue();
        assertThat(off.path("capabilities").path("keyedTextPostCreate").booleanValue()).isFalse();
        assertThat(on.path("capabilities").path("keyedTextPostCreate").booleanValue()).isTrue();
        assertThat(on.path("capabilities").path("keyedMessageReplay").booleanValue()).isFalse();
    }

    @Test void gifCommentCapabilityIsAnIndependentDefaultFalseEnvironmentSwitch() {
        var jdbc = mock(JdbcTemplate.class);
        var media = mock(com.nexora.media.api.MediaAccess.class);
        when(jdbc.queryForObject(anyString(),eq(Boolean.class))).thenReturn(true);
        var mapper = new PlatformConfiguration().nexoraObjectMapper();
        var message = new KeyedMessageReplayCapability(false,mock(JdbcTemplate.class));
        for (boolean optIn : new boolean[]{false,true}) {
            try (var context = new org.springframework.context.annotation.AnnotationConfigApplicationContext()) {
                var sources=context.getEnvironment().getPropertySources();
                sources.remove(org.springframework.core.env.StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
                sources.remove(org.springframework.core.env.StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
                if (optIn) sources.addFirst(new org.springframework.core.env.MapPropertySource(
                        "gif-fixture", java.util.Map.of("NEXORA_GIF_COMMENTS_ENABLED","true")));
                context.registerBean(JdbcTemplate.class,() -> jdbc);
                context.registerBean(com.nexora.media.api.MediaAccess.class,() -> media);
                context.register(com.nexora.comments.domain.CommentGifSupport.class);
                context.refresh();
                var capability = context.getBean(com.nexora.comments.domain.CommentGifSupport.class);
                assertThat(capability.available()).isEqualTo(optIn);
                var response = mapper.valueToTree(controller(message,() -> false,capability).config().getBody());
                assertThat(response.path("capabilities").path("gifComments").isBoolean()).isTrue();
                assertThat(response.path("capabilities").path("gifComments").booleanValue()).isEqualTo(optIn);
                assertThat(response.path("capabilities").path("keyedMessageReplay").booleanValue()).isFalse();
                verify(jdbc,times(optIn ? 1 : 0)).queryForObject(anyString(),eq(Boolean.class));
                verifyNoInteractions(media);
            }
        }
        when(jdbc.queryForObject(anyString(),eq(Boolean.class))).thenReturn(false);
        assertThat(new com.nexora.comments.domain.CommentGifSupport(media,jdbc,true).available()).isFalse();
        when(jdbc.queryForObject(anyString(),eq(Boolean.class)))
                .thenThrow(new DataAccessResourceFailureException("fixture"));
        assertThat(new com.nexora.comments.domain.CommentGifSupport(media,jdbc,true).available()).isFalse();
    }

    private static MetaController controller(KeyedMessageReplayCapability capability) {
        return controller(capability, () -> false);
    }

    private static MetaController controller(KeyedMessageReplayCapability capability,
            com.nexora.posts.api.KeyedTextPostCreateCapability textCapability) {
        return controller(capability,textCapability,() -> false);
    }

    private static MetaController controller(KeyedMessageReplayCapability capability,
            com.nexora.posts.api.KeyedTextPostCreateCapability textCapability,
            com.nexora.comments.api.CommentGifCapability gifCapability) {
        var props=PropertiesFixture.defaults();
        var effective=mock(EffectiveLimits.class);
        when(effective.current()).thenReturn(props.limits());
        return new MetaController(effective,props,mock(JdbcTemplate.class),mock(StringRedisTemplate.class),
                Clock.systemUTC(),mock(),mock(),mock(),mock(),mock(),mock(),mock(),capability, textCapability, () -> false, gifCapability, () -> false, () -> false);
    }
}
