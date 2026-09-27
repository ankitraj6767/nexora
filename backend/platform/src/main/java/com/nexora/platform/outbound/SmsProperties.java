package com.nexora.platform.outbound;

import com.nexora.platform.config.SecretString;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * SMS provider settings. Only the block for the selected provider ({@code nexora.providers.sms}) is read.
 *
 * @param allowedPrefixes E.164 prefixes we will text, e.g. {@code +91}. Empty means every country. This is the
 *                        main control against SMS pumping (toll fraud through a sign-in form), which is why the
 *                        shipped default is the one market the product launches in rather than the whole world
 * @param twilio          Twilio Messages API
 * @param sns             Amazon SNS direct publish
 */
@ConfigurationProperties(prefix = "nexora.sms")
public record SmsProperties(List<String> allowedPrefixes, Twilio twilio, Sns sns) {

    public SmsProperties {
        allowedPrefixes = allowedPrefixes == null ? List.of()
                : allowedPrefixes.stream().map(String::strip).filter(p -> !p.isEmpty()).toList();
        twilio = twilio == null ? new Twilio(null, null, null, null, null) : twilio;
        sns = sns == null ? new Sns(null, null, null, null, null, null) : sns;
    }

    /** Whether a number may be texted at all. */
    public boolean allows(String e164) {
        return allowedPrefixes.isEmpty() || allowedPrefixes.stream().anyMatch(e164::startsWith);
    }

    /**
     * @param accountSid          {@code AC…}
     * @param authToken           the account's auth token, or an API key secret when {@code accountSid} is paired
     *                            with a key; kept in the secret store
     * @param fromNumber          an E.164 sender, used when no messaging service is configured
     * @param messagingServiceSid {@code MG…}; preferred, because it carries sender pools and India DLT registration
     * @param endpoint            tests only; defaults to {@code https://api.twilio.com}
     */
    public record Twilio(String accountSid, SecretString authToken, String fromNumber, String messagingServiceSid,
                         String endpoint) {
        public String baseUrl() {
            return endpoint == null || endpoint.isBlank() ? "https://api.twilio.com" : endpoint.replaceAll("/+$", "");
        }
    }

    /**
     * @param region             e.g. {@code ap-south-1}
     * @param senderId           alphanumeric sender id where the destination country supports one
     * @param originationNumber  a dedicated origination number, where required
     * @param dltEntityId        India DLT principal entity id; required by Indian carriers for every message
     * @param dltTemplateIds     {@code template=id} pairs, comma-separated, mapping each Nexora template to its
     *                           registered DLT template id
     * @param endpoint           tests only
     */
    public record Sns(String region, String senderId, String originationNumber, String dltEntityId,
                      String dltTemplateIds, String endpoint) {

        public Map<String, String> dltTemplateIdMap() {
            Map<String, String> ids = new LinkedHashMap<>();
            if (dltTemplateIds == null) {
                return ids;
            }
            for (String pair : dltTemplateIds.split(",")) {
                int equals = pair.indexOf('=');
                if (equals > 0) {
                    ids.put(pair.substring(0, equals).strip(), pair.substring(equals + 1).strip());
                }
            }
            return ids;
        }
    }
}
