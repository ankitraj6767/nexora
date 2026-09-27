package com.nexora.platform.outbound;

import com.nexora.platform.config.NexoraProperties;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Renders {@code sms/<template>[_<lang>].txt} with {@code {{variable}}} placeholders.
 *
 * <p>Two variables are always available: {@code productName}, and {@code webHost} — the host of the web app, used
 * for the WebOTP / SMS Retriever line ({@code @host #code}) that lets a browser or Android offer the code without
 * the person copying it. That line is bound to the origin, so a code texted for Nexora is never offered on a
 * look-alike site.
 *
 * <p>A missing template is an error thrown on the caller's thread, not a blank text.
 */
@Component
public class SmsRenderer {

    private static final Pattern VARIABLE = Pattern.compile("\\{\\{\\s*([A-Za-z0-9_]+)\\s*}}");

    private final String productName;
    private final String webHost;
    private final Map<String, String> cache = new ConcurrentHashMap<>();

    @org.springframework.beans.factory.annotation.Autowired
    public SmsRenderer(NexoraProperties properties) {
        this(properties.branding().productName(), hostOf(properties.branding().webBaseUrl()));
    }

    public SmsRenderer(String productName, String webHost) {
        this.productName = productName;
        this.webHost = webHost;
    }

    public String render(SmsSender.SmsMessage message) {
        String template = load(message.template(), message.locale());
        Map<String, String> variables = new HashMap<>(message.variables());
        variables.putIfAbsent("productName", productName);
        variables.putIfAbsent("webHost", webHost);
        Matcher matcher = VARIABLE.matcher(template);
        StringBuilder out = new StringBuilder();
        while (matcher.find()) {
            matcher.appendReplacement(out, Matcher.quoteReplacement(variables.getOrDefault(matcher.group(1), "")));
        }
        matcher.appendTail(out);
        return out.toString().strip();
    }

    public boolean exists(String template) {
        return new ClassPathResource(path(template, null)).exists();
    }

    private String load(String name, String locale) {
        String language = language(locale);
        return cache.computeIfAbsent(name + "|" + language, ignored -> {
            String localised = language == null ? null : read(path(name, language));
            if (localised != null) {
                return localised;
            }
            String fallback = read(path(name, null));
            if (fallback == null) {
                throw new SmsSender.SmsDeliveryException("No SMS template named " + name);
            }
            return fallback;
        });
    }

    private static String path(String name, String language) {
        if (!name.matches("[a-z0-9.-]+")) {
            throw new SmsSender.SmsDeliveryException("Invalid template name");
        }
        return "sms/" + name + (language == null ? "" : "_" + language) + ".txt";
    }

    private static String language(String locale) {
        if (locale == null || locale.isBlank()) {
            return null;
        }
        String language = Locale.forLanguageTag(locale.strip()).getLanguage();
        return language.isEmpty() || "en".equals(language) ? null : language.toLowerCase(Locale.ROOT);
    }

    private static String read(String path) {
        ClassPathResource resource = new ClassPathResource(path);
        if (!resource.exists()) {
            return null;
        }
        try (InputStream in = resource.getInputStream()) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8).replace("\r\n", "\n");
        } catch (IOException e) {
            throw new SmsSender.SmsDeliveryException("Could not read SMS template", e);
        }
    }

    static String hostOf(String url) {
        try {
            String host = URI.create(url).getHost();
            return host == null ? "" : host;
        } catch (IllegalArgumentException e) {
            return "";
        }
    }
}
