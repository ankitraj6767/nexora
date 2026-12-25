package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationPreferenceCheck;
import com.nexora.notifications.infrastructure.DeliveryRepository;
import com.nexora.notifications.infrastructure.DeviceTokenRepository;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.outbound.MailSender;
import com.nexora.platform.outbound.PushGateway;
import com.nexora.platform.outbound.PushSender;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Push and email for notifications: queued with the notification, sent by {@link NotificationDeliveryWorker}.
 *
 * <h2>Queued in the notification's transaction, decided at send time</h2>
 * The delivery rows commit atomically with the notification, so a crash cannot produce a notification that is
 * never pushed or a push for a notification that rolled back. Whether to actually send is decided later, against
 * the recipient's preferences, quiet hours and devices as they are <em>then</em> — somebody who turns email off a
 * second after a friend request arrives is not emailed about it.
 *
 * <h2>What is never sent</h2>
 * A delivery for a notification the recipient has already read (they saw it in the app), for a notification that
 * was deleted (purged with the content), or to a disabled token. Each ends {@code SUPPRESSED} with the reason, so
 * "why didn't I get a push?" has a truthful answer.
 */
@Service
public class NotificationDeliveryService {

    private static final Logger log = LoggerFactory.getLogger(NotificationDeliveryService.class);

    private final DeliveryRepository deliveries;
    private final DeviceTokenRepository tokens;
    private final NotificationRepository notifications;
    private final NotificationPreferenceCheck preferences;
    private final PushGateway push;
    private final MailSender mail;
    private final NexoraProperties.Branding branding;
    private final boolean emailAvailable;
    private final Clock clock;
    private final SocialGraph socialGraph;
    private final NotificationUnreadCounter unreadCounter;

    public NotificationDeliveryService(DeliveryRepository deliveries, DeviceTokenRepository tokens,
                                       NotificationRepository notifications,
                                       NotificationPreferenceCheck preferences, PushGateway push,
                                       MailSender mail, NexoraProperties properties, Clock clock, SocialGraph socialGraph,
                                       NotificationUnreadCounter unreadCounter) {
        this.deliveries = deliveries;
        this.tokens = tokens;
        this.notifications = notifications;
        this.preferences = preferences;
        this.push = push;
        this.mail = mail;
        this.branding = properties.branding();
        this.emailAvailable = !"log".equalsIgnoreCase(properties.providers().mail());
        this.clock = clock;
        this.socialGraph = socialGraph;
        this.unreadCounter = unreadCounter;
    }

    /**
     * Queues the external deliveries for a newly written notification. Called inside its transaction.
     *
     * <p>Only for channels that exist: no push row for somebody with no registered device, no email row when no
     * mail provider is configured. A queue of work that can never be done is noise in every dashboard that reads it.
     */
    public void enqueue(NotificationEntity notification) {
        Instant now = clock.instant();
        List<DeliveryEntity> rows = new ArrayList<>(2);
        if (push.available() && tokens.countActiveForUser(notification.getRecipientId()) > 0) {
            rows.add(DeliveryEntity.pending(Uuid7.generate(), notification.getId(),
                    notification.getRecipientId(), DeliveryEntity.Channel.PUSH, now));
        }
        // A category whose producer sends its own transactional mail gets no generic activity mail on top of it.
        if (emailAvailable && !notification.getCategory().hasOwnEmail()) {
            rows.add(DeliveryEntity.pending(Uuid7.generate(), notification.getId(),
                    notification.getRecipientId(), DeliveryEntity.Channel.EMAIL, now));
        }
        if (!rows.isEmpty()) {
            deliveries.saveAll(rows);
        }
    }

    /** Claims due work and leases it for two minutes, so a second worker instance skips it. */
    @Transactional
    public List<UUID> claim(int batch) {
        Instant now = clock.instant();
        List<DeliveryEntity> due = deliveries.claimDue(now, org.springframework.data.domain.Limit.of(batch));
        List<UUID> ids = new ArrayList<>(due.size());
        for (DeliveryEntity delivery : due) {
            delivery.lease(now.plusSeconds(120));
            ids.add(delivery.getId());
        }
        return ids;
    }

    /** Sends one delivery. Its own transaction, so one bad row cannot roll back the batch. */
    @Transactional
    public void process(UUID deliveryId) {
        DeliveryEntity delivery = deliveries.findById(deliveryId).orElse(null);
        if (delivery == null || !"PENDING".equals(delivery.getStatus())) {
            return;
        }
        Optional<NotificationEntity> notification =
                notifications.findOwned(delivery.getNotificationId(), delivery.getRecipientId());
        if (notification.isEmpty()) {
            delivery.suppressed("NOTIFICATION_GONE");
            return;
        }
        NotificationEntity note = notification.get();
        // The block purge is asynchronous. Recheck on the primary before resolving the actor's name,
        // device tokens, or any provider operation. A graph failure aborts this transaction; the worker
        // retries after its lease, never sending an unchecked notification. Genuine system notices have
        // no actor and do not rely on the graph.
        if (note.getActorId() != null && socialGraph.blockedEitherWay(note.getRecipientId(), note.getActorId())) {
            delivery.suppressed("BLOCKED");
            return;
        }
        if (note.isRead() && !note.getCategory().isCritical()) {
            delivery.suppressed("ALREADY_READ");
            return;
        }

        var resolved = preferences.deliveryProfile(note.getRecipientId(), note.getCategory());
        if (resolved.isEmpty()) {
            delivery.retryLater("PREFERENCES_UNAVAILABLE", clock.instant());
            return;
        }
        NotificationPreferenceCheck.DeliveryProfile profile = resolved.orElseThrow();
        String actorName = note.getActorId() == null ? null
                : preferences.displayNames(List.of(note.getActorId())).get(note.getActorId());
        NotificationCopy.Copy copy = NotificationCopy.of(note.getCategory(), actorName, profile.previewMode(),
                profile.locale(), branding.productName(), note.getTargetType(), note.getTargetId());

        switch (delivery.getChannel()) {
            case PUSH -> pushOne(delivery, note, profile, copy);
            case EMAIL -> emailOne(delivery, note, profile, copy);
        }
    }

    private void pushOne(DeliveryEntity delivery, NotificationEntity note,
                         NotificationPreferenceCheck.DeliveryProfile profile, NotificationCopy.Copy copy) {
        if (!profile.push()) {
            delivery.suppressed("PREFERENCE");
            return;
        }
        if (profile.quietNow()) {
            delivery.suppressed("QUIET_HOURS");
            return;
        }
        Map<String, String> data = new LinkedHashMap<>();
        data.put("notificationId", note.getId().toString());
        data.put("category", note.getCategory().name());
        data.put("path", copy.path());
        if (note.getTargetType() != null && note.getTargetId() != null) {
            data.put("targetType", note.getTargetType());
            data.put("targetId", note.getTargetId().toString());
        }
        Integer unread = null;
        try {
            unread = (int) Math.min(Integer.MAX_VALUE, unreadCounter.fresh(note.getRecipientId()));
        } catch (RuntimeException unavailable) {
            // No fake zero and no raw fallback. An optional badge must not suppress a valid actorless
            // security alert; the count transaction is isolated from the provider transaction.
            log.debug("Push badge unavailable for recipient {}", note.getRecipientId());
        }
        String collapse = note.getGroupId() != null ? note.getGroupId().toString() : null;
        PushSender.PushMessage message = new PushSender.PushMessage(copy.title(), copy.body(), data, collapse, unread);

        // Lock the current active owner rows, not a device snapshot captured before account switching.
        List<DeviceTokenEntity> devices = tokens.findActiveForDelivery(note.getRecipientId());
        if (devices.isEmpty()) {
            delivery.suppressed("NO_DEVICE");
            return;
        }
        Instant now = clock.instant();
        String sentRef = null;
        boolean retry = false;
        String lastError = null;
        for (DeviceTokenEntity device : devices) {
            Optional<PushSender> sender = push.sender(device.getProvider());
            if (sender.isEmpty()) {
                continue;
            }
            PushSender.Result result = sender.get().send(device.getToken(), message);
            switch (result.outcome()) {
                case SENT -> {
                    device.recordSuccess(now);
                    sentRef = sentRef == null ? result.providerRef() : sentRef;
                }
                case INVALID_TOKEN -> {
                    device.disable(now);
                    lastError = result.errorCode();
                }
                case RETRY -> {
                    retry = true;
                    lastError = result.errorCode();
                }
                case FAILED -> {
                    device.recordFailure(now);
                    lastError = result.errorCode();
                }
            }
            tokens.save(device);
        }
        if (sentRef != null || (!retry && lastError == null)) {
            delivery.sent(sentRef, now);
        } else if (retry) {
            delivery.retryLater(lastError, now);
        } else {
            delivery.failed(lastError);
        }
    }

    private void emailOne(DeliveryEntity delivery, NotificationEntity note,
                          NotificationPreferenceCheck.DeliveryProfile profile, NotificationCopy.Copy copy) {
        if (!profile.email()) {
            delivery.suppressed("PREFERENCE");
            return;
        }
        if (profile.emailAddress() == null) {
            delivery.suppressed("NO_ADDRESS");
            return;
        }
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("productName", branding.productName());
        variables.put("message", copy.body());
        variables.put("openUrl", branding.webBaseUrl() + copy.path());
        variables.put("settingsUrl", branding.webBaseUrl() + "/settings/notifications");
        variables.put("supportEmail", branding.supportEmail());
        try {
            mail.send(new MailSender.MailMessage(profile.emailAddress(), "notifications.activity",
                    copy.body(), variables, profile.locale()));
            delivery.sent(null, clock.instant());
        } catch (MailSender.MailDeliveryException e) {
            log.debug("Email for notification {} deferred: {}", note.getId(), e.getMessage());
            delivery.retryLater("MAIL_QUEUE", clock.instant());
        }
    }

    /** Retention: delivery rows are operational records, not history. Thirty days answers any support question. */
    @Transactional
    public int purgeOld() {
        return deliveries.deleteFinishedBefore(clock.instant().minus(java.time.Duration.ofDays(30)));
    }
}
