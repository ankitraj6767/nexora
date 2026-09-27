package com.nexora.platform;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.nexora.platform.config.EdgeTrustProperties;
import com.nexora.platform.config.NexoraProperties;
import org.springframework.boot.autoconfigure.jackson.Jackson2ObjectMapperBuilderCustomizer;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.core.Ordered;
import org.springframework.context.MessageSource;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.support.ReloadableResourceBundleMessageSource;
import org.springframework.web.filter.ForwardedHeaderFilter;

import java.time.Clock;
import java.time.ZoneOffset;

/**
 * Wires the shared kernel.
 *
 * <p>Imported by every deployable ({@code api}, {@code realtime}, {@code workers}) so that all three
 * share one error envelope, one clock, one JSON contract and one set of security primitives. That
 * sharing is the reason the three-process split in {@code adr/0009} costs nothing in duplication.
 */
@Configuration
@EnableConfigurationProperties({NexoraProperties.class, EdgeTrustProperties.class,
        com.nexora.platform.outbound.MailProperties.class,
        com.nexora.platform.outbound.PushProperties.class,
        com.nexora.platform.outbound.SmsProperties.class})
@ComponentScan(basePackages = "com.nexora.platform")
public class PlatformConfiguration {

    /**
     * Injected everywhere instead of calling {@code Instant.now()}.
     *
     * <p>UTC, always. A local-zone clock in a global product produces bugs that only appear in one
     * timezone and only sometimes, which is the worst kind. Tests substitute a fixed clock, which is
     * why no test in this codebase needs to sleep.
     */
    @Bean
    public Clock clock() {
        return Clock.system(ZoneOffset.UTC);
    }

    /**
     * JSON contract, applied identically to every request and response.
     *
     * <p>{@code FAIL_ON_UNKNOWN_PROPERTIES} is the important one: it turns an attempt to smuggle a
     * {@code role} field into a {@code 400} instead of a silently ignored field. See
     * {@code THREAT_MODEL.md} T-05 and {@code ProblemMapper#handleUnreadable}.
     */
    @Bean
    public Jackson2ObjectMapperBuilderCustomizer nexoraJacksonCustomizer() {
        return builder -> builder
                .modules(new JavaTimeModule())
                // Reject anything we did not ask for.
                .featuresToEnable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                // RFC 3339 strings, not epoch numbers (CANONICAL_DECISIONS.md §8).
                .featuresToDisable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
                // Enums by name, and an unknown value is an error rather than a null.
                .featuresToDisable(DeserializationFeature.READ_UNKNOWN_ENUM_VALUES_AS_NULL)
                // Omit nulls: a client should not have to distinguish "absent" from "null", and an
                // absent field is how we hide a value a viewer may not see (PRIVACY_MODEL.md §2.1 #6).
                .serializationInclusion(JsonInclude.Include.NON_NULL)
                .timeZone("UTC");
    }

    /**
     * Localised error and notification copy. Keys are {@code error.<CODE>} for {@code ErrorCode} and
     * {@code notification.<category>} for notifications.
     *
     * <p>{@code fallbackToSystemLocale = false} so a missing translation falls back to the bundled
     * default rather than to whatever locale the server happens to run in.
     */
    @Bean
    public MessageSource messageSource() {
        ReloadableResourceBundleMessageSource source = new ReloadableResourceBundleMessageSource();
        source.setBasenames("classpath:messages/errors", "classpath:messages/notifications");
        source.setDefaultEncoding("UTF-8");
        source.setFallbackToSystemLocale(false);
        source.setUseCodeAsDefaultMessage(false);
        source.setCacheSeconds(60);
        return source;
    }

    /**
     * Honours {@code X-Forwarded-*} so that generated URLs and the client IP reflect the edge rather
     * than the ALB. Safe because the ALB and CloudFront strip and regenerate these headers, and the
     * origin only accepts traffic from the CloudFront prefix list.
     */
    @Bean
    public FilterRegistrationBean<ForwardedHeaderFilter> forwardedHeaderFilter() {
        // Explicitly ordered. A bare Filter bean runs at LOWEST_PRECEDENCE — after Spring Security and
        // after TrustedClientAddressFilter — so the address it resolved was not the one the rate limiters
        // saw, and it would overwrite the BFF-asserted address that filter is there to establish.
        FilterRegistrationBean<ForwardedHeaderFilter> registration =
                new FilterRegistrationBean<>(new ForwardedHeaderFilter());
        registration.setOrder(Ordered.HIGHEST_PRECEDENCE + 1);
        return registration;
    }
}
