package com.nexora.platform.outbound;

import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.sesv2.SesV2Client;
import software.amazon.awssdk.services.sesv2.model.Body;
import software.amazon.awssdk.services.sesv2.model.Content;
import software.amazon.awssdk.services.sesv2.model.Destination;
import software.amazon.awssdk.services.sesv2.model.EmailContent;
import software.amazon.awssdk.services.sesv2.model.Message;
import software.amazon.awssdk.services.sesv2.model.SendEmailRequest;

/**
 * Amazon SES v2 API delivery, authenticated with the task's IAM role through the default credential chain.
 *
 * <p>Preferred over SES's SMTP interface on AWS: there is no SMTP password to store, rotate or leak, and the role
 * can be scoped to {@code ses:SendEmail} on the one verified identity.
 */
@Service
@ConditionalOnProperty(name = "nexora.providers.mail", havingValue = "ses")
public class SesMailSender implements MailSender {

    private static final Logger log = LoggerFactory.getLogger(SesMailSender.class);

    private final SesV2Client ses;
    private final MailRenderer renderer;
    private final MailProperties mail;
    private final OutboundDispatcher<MailMessage> dispatcher;

    public SesMailSender(MailProperties mail, MailRenderer renderer, ObjectProvider<MeterRegistry> meters) {
        if (mail.ses().region() == null || mail.ses().region().isBlank()) {
            throw new IllegalStateException("nexora.providers.mail=ses needs nexora.mail.ses.region (NEXORA_SES_REGION)");
        }
        this.mail = mail;
        this.renderer = renderer;
        this.ses = SesV2Client.builder().region(Region.of(mail.ses().region())).build();
        this.dispatcher = new OutboundDispatcher<>("mail", "ses", meters.getIfAvailable(), MailMessage::template);
        log.info("Mail provider is SES ({})", mail.ses().region());
    }

    @Override
    public void send(MailMessage message) {
        MailRenderer.Rendered rendered = renderer.render(message);
        try {
            submit(message, rendered);
        } catch (java.util.concurrent.RejectedExecutionException e) {
            throw new MailDeliveryException("Mail queue is full");
        }
    }

    private void submit(MailMessage message, MailRenderer.Rendered rendered) {
        dispatcher.submit(message, ignored -> {
            SendEmailRequest.Builder request = SendEmailRequest.builder()
                    .fromEmailAddress("%s <%s>".formatted(mail.fromName().replace("\"", ""), mail.from()))
                    .destination(Destination.builder().toAddresses(message.to()).build())
                    .content(EmailContent.builder().simple(Message.builder()
                            .subject(utf8(rendered.subject()))
                            .body(Body.builder().text(utf8(rendered.text())).html(utf8(rendered.html())).build())
                            .build()).build());
            if (mail.ses().configurationSet() != null && !mail.ses().configurationSet().isBlank()) {
                request.configurationSetName(mail.ses().configurationSet());
            }
            ses.sendEmail(request.build());
        });
    }

    private static Content utf8(String value) {
        return Content.builder().data(value).charset("UTF-8").build();
    }

    @Override
    public String providerName() {
        return "ses";
    }

    @PreDestroy
    void shutdown() {
        dispatcher.close();
        ses.close();
    }
}
