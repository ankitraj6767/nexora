package com.nexora.platform.outbound;

import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.sns.SnsClient;
import software.amazon.awssdk.services.sns.SnsClientBuilder;
import software.amazon.awssdk.services.sns.model.InvalidParameterException;
import software.amazon.awssdk.services.sns.model.MessageAttributeValue;
import software.amazon.awssdk.services.sns.model.PublishRequest;

import java.net.URI;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.RejectedExecutionException;

/**
 * Amazon SNS direct-to-number publish, authenticated with the task's IAM role (grant {@code sns:Publish} with no
 * topic resource — nothing else).
 *
 * <p>Always {@code Transactional}, which SNS routes for deliverability rather than cost. For India, carriers refuse
 * any message without its DLT entity and template ids, so both are attached when configured.
 */
@Service
@ConditionalOnProperty(name = "nexora.providers.sms", havingValue = "sns")
public class SnsSmsSender implements SmsSender {

    private static final Logger log = LoggerFactory.getLogger(SnsSmsSender.class);

    private final SnsClient sns;
    private final SmsProperties.Sns config;
    private final Map<String, String> dltTemplateIds;
    private final SmsRenderer renderer;
    private final OutboundDispatcher<SmsMessage> dispatcher;

    @Autowired
    public SnsSmsSender(SmsProperties properties, SmsRenderer renderer, ObjectProvider<MeterRegistry> meters) {
        this(properties.sns(), renderer, client(properties.sns()), meters.getIfAvailable());
    }

    SnsSmsSender(SmsProperties.Sns config, SmsRenderer renderer, SnsClient sns, MeterRegistry meters) {
        this.config = config;
        this.sns = sns;
        this.renderer = renderer;
        this.dltTemplateIds = config.dltTemplateIdMap();
        this.dispatcher = new OutboundDispatcher<>("sms", "sns", meters, SmsMessage::template);
        log.info("SMS provider is SNS ({})", config.region());
    }

    private static SnsClient client(SmsProperties.Sns config) {
        if (config.region() == null || config.region().isBlank()) {
            throw new IllegalStateException("nexora.providers.sms=sns needs NEXORA_SNS_REGION");
        }
        SnsClientBuilder builder = SnsClient.builder().region(Region.of(config.region()));
        if (config.endpoint() != null && !config.endpoint().isBlank()) {
            builder.endpointOverride(URI.create(config.endpoint()));
        }
        return builder.build();
    }

    @Override
    public void send(SmsMessage message) {
        String body = renderer.render(message);
        try {
            dispatcher.submit(message, queued -> transmit(queued, body));
        } catch (RejectedExecutionException e) {
            throw new SmsDeliveryException("SMS queue is full");
        }
    }

    void transmit(SmsMessage message, String body) {
        Map<String, MessageAttributeValue> attributes = new LinkedHashMap<>();
        attributes.put("AWS.SNS.SMS.SMSType", string("Transactional"));
        if (present(config.senderId())) {
            attributes.put("AWS.SNS.SMS.SenderID", string(config.senderId()));
        }
        if (present(config.originationNumber())) {
            attributes.put("AWS.MM.SMS.OriginationNumber", string(config.originationNumber()));
        }
        if (present(config.dltEntityId())) {
            attributes.put("AWS.MM.SMS.EntityId", string(config.dltEntityId()));
        }
        String templateId = dltTemplateIds.get(message.template());
        if (present(templateId)) {
            attributes.put("AWS.MM.SMS.TemplateId", string(templateId));
        }
        try {
            sns.publish(PublishRequest.builder()
                    .phoneNumber(message.to())
                    .message(body)
                    .messageAttributes(attributes)
                    .build());
        } catch (InvalidParameterException e) {
            // A number SNS will never deliver to. Retrying is billed and pointless.
            throw new OutboundDispatcher.PermanentFailure("SNS refused the parameters (InvalidParameter)");
        }
    }

    private static MessageAttributeValue string(String value) {
        return MessageAttributeValue.builder().dataType("String").stringValue(value).build();
    }

    private static boolean present(String value) {
        return value != null && !value.isBlank();
    }

    @Override
    public String providerName() {
        return "sns";
    }

    @PreDestroy
    void shutdown() {
        dispatcher.close();
        sns.close();
    }
}
