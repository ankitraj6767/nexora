package com.nexora.platform.outbound;

import com.nexora.platform.config.NexoraProperties;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("mail rendering")
class MailRendererTest {

    private final MailRenderer renderer = new MailRenderer(new NexoraProperties.Branding(
            "Nexora", "Nexora Technologies", "support@nexora.example",
            "https://nexora.example", "https://admin.nexora.example", "https://api.nexora.example"));

    private static MailSender.MailMessage message(String template, Map<String, String> variables, String locale) {
        return new MailSender.MailMessage("someone@example.com", template, "fallback subject", variables, locale);
    }

    @Test
    void substitutesVariablesIntoSubjectAndBody() {
        MailRenderer.Rendered rendered = renderer.render(message("auth.email-verification",
                Map.of("code", "123456", "validForMinutes", "30", "productName", "Nexora",
                        "supportEmail", "support@nexora.example"), "en-IN"));

        assertThat(rendered.subject()).isEqualTo("Your Nexora verification code");
        assertThat(rendered.text()).contains("123456").contains("30 minutes").doesNotContain("{{");
        assertThat(rendered.html()).contains("123456");
    }

    @Test
    void escapesUserInfluencedValuesInHtml() {
        MailRenderer.Rendered rendered = renderer.render(message("auth.new-device",
                Map.of("productName", "Nexora", "platform", "<script>alert(1)</script>", "appVersion", "1",
                        "approximateCity", "Pune", "sessionsUrl", "https://nexora.example/settings",
                        "supportEmail", "s@x"), "en"));

        assertThat(rendered.html()).doesNotContain("<script>").contains("&lt;script&gt;");
        // The plain-text part is text; it is not escaped and must not be.
        assertThat(rendered.text()).contains("<script>");
    }

    @Test
    void rendersAUrlLineAsAButtonAndRefusesNonHttpLinks() {
        MailRenderer.Rendered safe = renderer.render(message("auth.password-reset",
                Map.of("resetUrl", "https://nexora.example/reset-password?token=abc", "validForMinutes", "30",
                        "productName", "Nexora", "supportEmail", "s@x"), "en"));
        assertThat(safe.html()).contains("href=\"https://nexora.example/reset-password?token=abc\"")
                .contains("Reset password");

        MailRenderer.Rendered hostile = renderer.render(message("auth.password-reset",
                Map.of("resetUrl", "javascript:alert(1)", "validForMinutes", "30",
                        "productName", "Nexora", "supportEmail", "s@x"), "en"));
        assertThat(hostile.html()).doesNotContain("javascript:");
    }

    @Test
    void choosesTheTranslationAndFallsBackToTheDefault() {
        Map<String, String> vars = Map.of("code", "1", "validForMinutes", "5", "productName", "Nexora",
                "supportEmail", "s@x");
        assertThat(renderer.render(message("auth.email-verification", vars, "hi-IN")).subject())
                .isEqualTo("आपका Nexora सत्यापन कोड");
        assertThat(renderer.render(message("auth.email-verification", vars, "fr-FR")).subject())
                .isEqualTo("Your Nexora verification code");
        assertThat(renderer.render(message("auth.email-verification", vars, null)).subject())
                .isEqualTo("Your Nexora verification code");
    }

    @Test
    void aMissingTemplateIsAnErrorNotAnEmptyMail() {
        assertThatThrownBy(() -> renderer.render(message("auth.no-such-template", Map.of(), "en")))
                .isInstanceOf(MailSender.MailDeliveryException.class);
        assertThatThrownBy(() -> renderer.render(message("../../etc/passwd", Map.of(), "en")))
                .isInstanceOf(MailSender.MailDeliveryException.class);
    }
}
