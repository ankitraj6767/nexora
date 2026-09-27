package com.nexora.platform.outbound;

import com.nexora.platform.config.NexoraProperties;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;
import org.springframework.web.util.HtmlUtils;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Turns a {@link MailSender.MailMessage} into a subject, a plain-text body and an HTML body.
 *
 * <h2>Templates are text, in the classpath, per language</h2>
 * {@code mail/<template>.txt} is the default and {@code mail/<template>_<lang>.txt} a translation, chosen from the
 * message's locale with a fallback to the default — never to the JVM's locale, which is a fact about the server.
 * A template is an optional {@code subject:} line, a {@code ---} line, then the body with {@code {{variable}}}
 * placeholders. Text rather than an HTML template language because every mail here is a short, security-relevant
 * message whose plain-text part is what a careful reader and every spam filter actually reads.
 *
 * <h2>The HTML is generated, and every value is escaped</h2>
 * Variables are HTML-escaped before substitution into the HTML part — a display name or a city is user-influenced
 * text, and an unescaped one is markup injection into somebody else's inbox. A line that is exactly one URL
 * variable renders as a button, since those are the actions the mail exists for. Branding comes from
 * configuration, never from a literal.
 *
 * <h2>A missing template is an error, not an empty mail</h2>
 * Sending the subject alone with no code in it would look like a delivery and help nobody.
 * {@code MailTemplateCoverageTest} fails the build when a template a caller names does not exist.
 */
@Component
public class MailRenderer {

    private static final Pattern VARIABLE = Pattern.compile("\\{\\{\\s*([A-Za-z0-9_]+)\\s*}}");
    private static final Pattern URL_LINE = Pattern.compile("^\\s*\\{\\{\\s*([A-Za-z0-9_]*Url)\\s*}}\\s*$");

    private final NexoraProperties.Branding branding;
    private final Map<String, Template> cache = new ConcurrentHashMap<>();

    @org.springframework.beans.factory.annotation.Autowired
    public MailRenderer(NexoraProperties properties) {
        this(properties.branding());
    }

    public MailRenderer(NexoraProperties.Branding branding) {
        this.branding = branding;
    }

    public record Rendered(String subject, String text, String html) {
        @Override
        public String toString() {
            return "Rendered[subject withheld]";
        }
    }

    record Template(String subject, String body) {
    }

    public Rendered render(MailSender.MailMessage message) {
        Template template = load(message.template(), message.locale());
        Map<String, String> variables = message.variables();

        String subject = template.subject() != null
                ? substitute(template.subject(), variables, false)
                : message.subject();
        String text = substitute(template.body(), variables, false).strip() + "\n";
        return new Rendered(subject, text, html(template.body(), variables));
    }

    /** Whether a template exists in its default language. Used by the coverage test. */
    public boolean exists(String templateName) {
        return new ClassPathResource(path(templateName, null)).exists();
    }

    // ------------------------------------------------------------------ loading

    private Template load(String name, String locale) {
        String language = language(locale);
        String key = name + "|" + language;
        return cache.computeIfAbsent(key, ignored -> {
            Template localised = language == null ? null : read(path(name, language));
            if (localised != null) {
                return localised;
            }
            Template fallback = read(path(name, null));
            if (fallback == null) {
                throw new MailSender.MailDeliveryException("No mail template named " + name);
            }
            return fallback;
        });
    }

    private static String path(String name, String language) {
        if (!name.matches("[a-z0-9.-]+")) {
            throw new MailSender.MailDeliveryException("Invalid template name");
        }
        return "mail/" + name + (language == null ? "" : "_" + language) + ".txt";
    }

    private static String language(String locale) {
        if (locale == null || locale.isBlank()) {
            return null;
        }
        String language = Locale.forLanguageTag(locale.strip()).getLanguage();
        return language.isEmpty() || "en".equals(language) ? null : language.toLowerCase(Locale.ROOT);
    }

    private static Template read(String path) {
        ClassPathResource resource = new ClassPathResource(path);
        if (!resource.exists()) {
            return null;
        }
        try (InputStream in = resource.getInputStream()) {
            String raw = new String(in.readAllBytes(), StandardCharsets.UTF_8).replace("\r\n", "\n");
            int separator = raw.indexOf("\n---\n");
            if (separator < 0) {
                return new Template(null, raw);
            }
            String header = raw.substring(0, separator);
            String subject = null;
            for (String line : header.split("\n")) {
                if (line.toLowerCase(Locale.ROOT).startsWith("subject:")) {
                    subject = line.substring("subject:".length()).strip();
                }
            }
            return new Template(subject, raw.substring(separator + 5));
        } catch (IOException e) {
            throw new MailSender.MailDeliveryException("Could not read mail template", e);
        }
    }

    // ------------------------------------------------------------------ rendering

    private static String substitute(String source, Map<String, String> variables, boolean escape) {
        Matcher matcher = VARIABLE.matcher(source);
        StringBuilder out = new StringBuilder();
        while (matcher.find()) {
            String value = variables.getOrDefault(matcher.group(1), "");
            matcher.appendReplacement(out, Matcher.quoteReplacement(escape ? HtmlUtils.htmlEscape(value) : value));
        }
        matcher.appendTail(out);
        return out.toString();
    }

    private String html(String body, Map<String, String> variables) {
        StringBuilder content = new StringBuilder();
        for (String paragraph : body.strip().split("\n\\s*\n")) {
            Matcher url = URL_LINE.matcher(paragraph);
            if (url.matches()) {
                String href = variables.getOrDefault(url.group(1), "");
                if (href.startsWith("https://") || href.startsWith("http://")) {
                    String safe = HtmlUtils.htmlEscape(href);
                    content.append("<p style=\"margin:24px 0\"><a href=\"").append(safe)
                            .append("\" style=\"background:#5B5BD6;color:#ffffff;padding:12px 20px;")
                            .append("border-radius:8px;text-decoration:none;font-weight:600;display:inline-block\">")
                            .append(buttonLabel(url.group(1))).append("</a></p>")
                            .append("<p style=\"font-size:12px;color:#6B7280;word-break:break-all\">")
                            .append(safe).append("</p>");
                }
                continue;
            }
            String escaped = substitute(HtmlUtils.htmlEscape(paragraph), variables, true)
                    .replace("\n", "<br>");
            content.append("<p style=\"margin:0 0 16px\">").append(escaped).append("</p>");
        }
        String product = HtmlUtils.htmlEscape(branding.productName());
        return """
                <!doctype html><html><body style="margin:0;background:#F8F9FB;font-family:-apple-system,\
                Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827">\
                <table role="presentation" width="100%%" cellpadding="0" cellspacing="0"><tr><td align="center" \
                style="padding:32px 16px"><table role="presentation" width="100%%" style="max-width:520px;\
                background:#ffffff;border:1px solid #E5E7EB;border-radius:12px"><tr><td style="padding:32px">\
                <p style="margin:0 0 24px;font-size:20px;font-weight:700">%s</p>%s</td></tr></table>\
                <p style="font-size:12px;color:#6B7280;margin-top:16px">%s</p></td></tr></table></body></html>"""
                .formatted(product, content, HtmlUtils.htmlEscape(branding.legalName()));
    }

    private static String buttonLabel(String variable) {
        return switch (variable) {
            case "resetUrl" -> "Reset password";
            case "signInUrl" -> "Sign in";
            case "sessionsUrl" -> "Review devices";
            case "securityUrl" -> "Security settings";
            case "recoverUrl" -> "Secure my account";
            case "openUrl" -> "Open";
            default -> "Open";
        };
    }
}
