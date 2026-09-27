package com.nexora.architecture;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.outbound.MailRenderer;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Every mail template the code sends exists.
 *
 * <p>A missing template makes the real providers refuse the send, which in production means somebody never gets
 * their verification code — and the {@code log} provider used in development renders variables without a
 * template, so nothing local would reveal it. This test is the only place it shows up before users do.
 */
@DisplayName("mail template coverage")
class MailTemplateCoverageTest {

    private static final Pattern TEMPLATE_LITERAL = Pattern.compile("\"([a-z]+\\.[a-z]+(?:-[a-z]+)*)\"");

    @Test
    void everyTemplateNamedInSourceExists() throws IOException {
        MailRenderer renderer = new MailRenderer(new NexoraProperties.Branding(
                "Nexora", "Nexora", "s@x", "https://a", "https://b", "https://c"));

        TreeSet<String> named = new TreeSet<>();
        try (Stream<Path> files = Files.walk(Path.of("src/main/java"))) {
            for (Path file : files.filter(path -> path.toString().endsWith(".java")).toList()) {
                String source = Files.readString(file);
                if (!source.contains("MailSender.MailMessage(")) {
                    continue;
                }
                Matcher matcher = TEMPLATE_LITERAL.matcher(source);
                while (matcher.find()) {
                    named.add(matcher.group(1));
                }
            }
        }

        assertThat(named).as("the scan found the templates at all").isNotEmpty();
        List<String> missing = new ArrayList<>();
        for (String template : named) {
            if (!renderer.exists(template)) {
                missing.add(template);
            }
        }
        assertThat(missing).as("templates named in source with no mail/<name>.txt").isEmpty();
    }

    @Test
    void everySmsTemplateNamedInSourceExists() throws IOException {
        com.nexora.platform.outbound.SmsRenderer renderer =
                new com.nexora.platform.outbound.SmsRenderer("Nexora", "nexora.example");
        TreeSet<String> named = new TreeSet<>();
        try (Stream<Path> files = Files.walk(Path.of("src/main/java"))) {
            for (Path file : files.filter(path -> path.toString().endsWith(".java")).toList()) {
                String source = Files.readString(file);
                if (!source.contains("SmsSender.SmsMessage(")) {
                    continue;
                }
                Matcher matcher = TEMPLATE_LITERAL.matcher(source);
                while (matcher.find()) {
                    named.add(matcher.group(1));
                }
            }
        }
        assertThat(named).as("the scan found the SMS templates at all").isNotEmpty();
        assertThat(named.stream().filter(template -> !renderer.exists(template)).toList())
                .as("templates named in source with no sms/<name>.txt").isEmpty();
    }
}
