package com.nexora.platform.outbound;

import com.nexora.platform.config.NexoraProperties;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import jakarta.mail.MessagingException;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.stereotype.Service;

import java.io.UnsupportedEncodingException;
import java.nio.charset.StandardCharsets;
import java.util.Properties;

/**
 * SMTP delivery. The provider for any SMTP relay: SES's SMTP interface, Postmark, Mailgun, SendGrid — and Mailpit
 * locally, which is how this class is verified end to end.
 *
 * <p>Refuses to start in staging or production without STARTTLS or without a host: a verification code sent in
 * the clear is a credential on the wire, and a provider with nowhere to send is the {@code log} provider with extra
 * steps.
 */
@Service
@ConditionalOnProperty(name = "nexora.providers.mail", havingValue = "smtp")
public class SmtpMailSender implements MailSender {

    private static final Logger log = LoggerFactory.getLogger(SmtpMailSender.class);

    private final JavaMailSenderImpl transport;
    private final MailRenderer renderer;
    private final MailProperties mail;
    private final OutboundDispatcher<MailMessage> dispatcher;

    public SmtpMailSender(MailProperties mail, MailRenderer renderer, NexoraProperties properties,
                          ObjectProvider<MeterRegistry> meters) {
        MailProperties.Smtp smtp = mail.smtp();
        if (smtp.host() == null || smtp.host().isBlank()) {
            throw new IllegalStateException("nexora.providers.mail=smtp needs nexora.mail.smtp.host (SMTP_HOST)");
        }
        if (properties.env().isProductionLike() && !smtp.starttls()) {
            throw new IllegalStateException("SMTP without STARTTLS is refused in " + properties.env()
                    + ". Set SMTP_STARTTLS=true.");
        }
        this.mail = mail;
        this.renderer = renderer;

        JavaMailSenderImpl sender = new JavaMailSenderImpl();
        sender.setHost(smtp.host());
        sender.setPort(smtp.port());
        sender.setDefaultEncoding(StandardCharsets.UTF_8.name());
        if (smtp.username() != null && !smtp.username().isBlank()) {
            sender.setUsername(smtp.username());
            sender.setPassword(smtp.password().reveal());
        }
        Properties javaMail = sender.getJavaMailProperties();
        javaMail.put("mail.smtp.auth", String.valueOf(smtp.username() != null && !smtp.username().isBlank()));
        javaMail.put("mail.smtp.starttls.enable", String.valueOf(smtp.starttls()));
        javaMail.put("mail.smtp.starttls.required", String.valueOf(smtp.starttls()));
        javaMail.put("mail.smtp.connectiontimeout", "10000");
        javaMail.put("mail.smtp.timeout", "15000");
        javaMail.put("mail.smtp.writetimeout", "15000");
        this.transport = sender;
        this.dispatcher = new OutboundDispatcher<>("mail", "smtp", meters.getIfAvailable(), MailMessage::template);

        log.info("Mail provider is SMTP ({}:{}, starttls={})", smtp.host(), smtp.port(), smtp.starttls());
    }

    @Override
    public void send(MailMessage message) {
        // Rendered on the caller's thread, so a missing template fails the request that caused it — loudly, in
        // tests — instead of disappearing into a background retry.
        MailRenderer.Rendered rendered = renderer.render(message);
        try {
            dispatcher.submit(message, ignored -> transmit(message.to(), rendered));
        } catch (java.util.concurrent.RejectedExecutionException e) {
            throw new MailDeliveryException("Mail queue is full");
        }
    }

    private void transmit(String to, MailRenderer.Rendered rendered) {
        try {
            MimeMessage mime = transport.createMimeMessage();
            MimeMessageHelper helper = new MimeMessageHelper(mime, true, StandardCharsets.UTF_8.name());
            helper.setFrom(new InternetAddress(mail.from(), mail.fromName(), StandardCharsets.UTF_8.name()));
            helper.setTo(to);
            helper.setSubject(rendered.subject());
            helper.setText(rendered.text(), rendered.html());
            // Transactional mail: ask mailbox providers not to auto-reply, and mark it as not bulk.
            mime.setHeader("Auto-Submitted", "auto-generated");
            transport.send(mime);
        } catch (MessagingException | UnsupportedEncodingException e) {
            throw new MailDeliveryException("SMTP send failed", e);
        }
    }

    @Override
    public String providerName() {
        return "smtp";
    }

    @PreDestroy
    void shutdown() {
        dispatcher.close();
    }
}
