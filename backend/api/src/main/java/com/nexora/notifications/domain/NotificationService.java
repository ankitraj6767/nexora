package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationGroup;
import com.nexora.notifications.infrastructure.NotificationGroupStore;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.notifications.infrastructure.PairBudgetStore;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.realtime.RealtimeNotice;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Clock;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Creates and reads in-app notifications.
 *
 * <h2>Four gates, in this order</h2>
 * <ol>
 *   <li><b>Self.</b> Nobody is told about their own action. Cheapest check, and the most common no-op.</li>
 *   <li><b>Block.</b> Bidirectional. A blocked account must not be able to reach someone through a
 *       notification, which would be a way around the block that leaves no trace on any surface the
 *       blocker looks at.</li>
 *   <li><b>Critical bypass.</b> {@code SECURITY_ALERT} and {@code ENFORCEMENT_NOTICE} skip everything below.
 *       A user who muted every notification still has to learn their password changed, because the case where
 *       that matters is the case where they did not change it.</li>
 *   <li><b>Per-pair budget.</b> {@code THREAT_MODEL.md} T-19. Five per hour and fifteen per day from one
 *       actor to one target; past that the notification is dropped, not queued.</li>
 * </ol>
 *
 * <p>The order matters for reasons beyond cost. Checking the budget before the block would let a blocked
 * account consume its target's budget, which is a way to suppress notifications from everyone else.
 *
 * <h2>Push and email</h2>
 * Written here as in-app rows; {@link NotificationDeliveryService#enqueue} queues push and email in the same
 * transaction, only for channels that actually exist in this deployment (a registered device and a configured
 * push provider; a real mail provider). No delivery row describes a send that could never happen.
 */
@Service
public class NotificationService {

    private static final Logger log = LoggerFactory.getLogger(NotificationService.class);

    /** Bounded extra candidates for the legacy array endpoint after live privacy filtering. */
    private static final int READ_OVERFETCH = 4;

    private static final String PAGE_ENDPOINT = "notifications.page";
    private final SignedCursor cursors;
    private final NotificationUnreadCounter unreadCounter;
    private final NotificationRepository notifications;
    private final NotificationGroupStore groups;
    private final PairBudgetStore budgets;
    /**
     * The recipient's preferences.
     *
     * <p>Declared as {@link com.nexora.notifications.api.NotificationPreferenceCheck}, whose interface lives in
     * this module and whose implementation lives in {@code users}. That inversion keeps the dependency arrow
     * pointing at this module rather than away from it, which is what lets {@code notifications} be extracted
     * without taking a preference store with it.
     */
    private final com.nexora.notifications.api.NotificationPreferenceCheck preferenceCheck;
    private final SocialGraph socialGraph;
    private final RealtimeBus bus;
    private final NexoraProperties.Limits limits;
    private final Clock clock;
    private final NotificationDeliveryService deliveries;
    /**
     * {@code notifications.NotificationCreated}, appended with the row. Null only for unit tests built with the
     * twelve-argument constructor; the Spring bean always has it.
     */
    private final com.nexora.platform.event.DomainEventPublisher events;
    /**
     * The unread badge cache ({@code unread:notifications:<recipientId>}, 30 s). Null for the legacy constructors,
     * which read the count uncached. See {@link com.nexora.platform.cache.UnreadCounts}.
     */
    private final com.nexora.platform.cache.CachePort cache;
    /** Recipients' muted keywords (NOTIFICATIONS and ALL scopes). */
    private final com.nexora.socialgraph.api.MutedKeywords mutedKeywords;
    /** Recipients' temporary interaction limits. */
    private final com.nexora.socialgraph.api.InteractionLimits interactionLimits;
    /** The text behind a target, by target type, lent by the owning modules for keyword matching only. */
    private final Map<String, com.nexora.notifications.api.NotificationTextSource> textSources;

    public NotificationService(NotificationRepository notifications,
                              NotificationGroupStore groups,
                              PairBudgetStore budgets,
                              com.nexora.notifications.api.NotificationPreferenceCheck preferenceCheck,
                              SocialGraph socialGraph,
                              RealtimeBus bus,
                              NexoraProperties properties,
                              Clock clock,
                              NotificationDeliveryService deliveries,
                              com.nexora.socialgraph.api.MutedKeywords mutedKeywords,
                              com.nexora.socialgraph.api.InteractionLimits interactionLimits,
                              List<com.nexora.notifications.api.NotificationTextSource> textSources) {
        this(notifications, groups, budgets, preferenceCheck, socialGraph, bus, properties, clock, deliveries,
                mutedKeywords, interactionLimits, textSources, null);
    }

    public NotificationService(NotificationRepository notifications,
                              NotificationGroupStore groups,
                              PairBudgetStore budgets,
                              com.nexora.notifications.api.NotificationPreferenceCheck preferenceCheck,
                              SocialGraph socialGraph,
                              RealtimeBus bus,
                              NexoraProperties properties,
                              Clock clock,
                              NotificationDeliveryService deliveries,
                              com.nexora.socialgraph.api.MutedKeywords mutedKeywords,
                              com.nexora.socialgraph.api.InteractionLimits interactionLimits,
                              List<com.nexora.notifications.api.NotificationTextSource> textSources,
                              com.nexora.platform.event.DomainEventPublisher events) {
        this(notifications, groups, budgets, preferenceCheck, socialGraph, bus, properties, clock, deliveries,
                mutedKeywords, interactionLimits, textSources, events, null);
    }

    public NotificationService(NotificationRepository notifications,
                              NotificationGroupStore groups,
                              PairBudgetStore budgets,
                              com.nexora.notifications.api.NotificationPreferenceCheck preferenceCheck,
                              SocialGraph socialGraph,
                              RealtimeBus bus,
                              NexoraProperties properties,
                              Clock clock,
                              NotificationDeliveryService deliveries,
                              com.nexora.socialgraph.api.MutedKeywords mutedKeywords,
                              com.nexora.socialgraph.api.InteractionLimits interactionLimits,
                              List<com.nexora.notifications.api.NotificationTextSource> textSources,
                              com.nexora.platform.event.DomainEventPublisher events,
                              com.nexora.platform.cache.CachePort cache) {
        this(notifications, groups, budgets, preferenceCheck, socialGraph, bus, properties, clock, deliveries,
                mutedKeywords, interactionLimits, textSources, events, cache, new SignedCursor(properties, clock));
    }

    public NotificationService(NotificationRepository notifications,
                              NotificationGroupStore groups,
                              PairBudgetStore budgets,
                              com.nexora.notifications.api.NotificationPreferenceCheck preferenceCheck,
                              SocialGraph socialGraph,
                              RealtimeBus bus,
                              NexoraProperties properties,
                              Clock clock,
                              NotificationDeliveryService deliveries,
                              com.nexora.socialgraph.api.MutedKeywords mutedKeywords,
                              com.nexora.socialgraph.api.InteractionLimits interactionLimits,
                              List<com.nexora.notifications.api.NotificationTextSource> textSources,
                              com.nexora.platform.event.DomainEventPublisher events,
                              com.nexora.platform.cache.CachePort cache, SignedCursor cursors) {
        this(notifications, groups, budgets, preferenceCheck, socialGraph, bus, properties, clock, deliveries,
                mutedKeywords, interactionLimits, textSources, events, cache, cursors,
                new NotificationUnreadCounter(notifications, socialGraph, cache));
    }

    @org.springframework.beans.factory.annotation.Autowired
    public NotificationService(NotificationRepository notifications,
                              NotificationGroupStore groups,
                              PairBudgetStore budgets,
                              com.nexora.notifications.api.NotificationPreferenceCheck preferenceCheck,
                              SocialGraph socialGraph,
                              RealtimeBus bus,
                              NexoraProperties properties,
                              Clock clock,
                              NotificationDeliveryService deliveries,
                              com.nexora.socialgraph.api.MutedKeywords mutedKeywords,
                              com.nexora.socialgraph.api.InteractionLimits interactionLimits,
                              List<com.nexora.notifications.api.NotificationTextSource> textSources,
                              com.nexora.platform.event.DomainEventPublisher events,
                              com.nexora.platform.cache.CachePort cache, SignedCursor cursors,
                              NotificationUnreadCounter unreadCounter) {
        this.unreadCounter = unreadCounter;
        this.cursors = cursors;
        this.cache = cache;
        this.events = events;
        this.mutedKeywords = mutedKeywords;
        this.interactionLimits = interactionLimits;
        Map<String, com.nexora.notifications.api.NotificationTextSource> byType = new java.util.HashMap<>();
        for (com.nexora.notifications.api.NotificationTextSource source : textSources) {
            if (byType.putIfAbsent(source.targetType(), source) != null) {
                throw new IllegalStateException("Two NotificationTextSource beans for " + source.targetType());
            }
        }
        this.textSources = Map.copyOf(byType);
        this.notifications = notifications;
        this.groups = groups;
        this.budgets = budgets;
        this.preferenceCheck = preferenceCheck;
        this.socialGraph = socialGraph;
        this.bus = bus;
        this.limits = properties.limits();
        this.clock = clock;
        this.deliveries = deliveries;
    }

    // ------------------------------------------------------------------ write

    /**
     * Creates a notification, or declines to.
     *
     * <p>Returns quietly rather than throwing when a gate rejects. A suppressed notification is a normal
     * outcome, not an error: the caller is an event handler, and throwing would fail the event, retry it, and
     * suppress it again five times before exhausting.
     *
     * <h2>Its own transaction, deliberately</h2>
     * {@code REQUIRES_NEW}, not the caller's. A post mentioning five people produces five independent calls,
     * and joining the caller's transaction makes them one unit: one failure marks the whole thing rollback-only,
     * so the four that succeeded are discarded and the handler's {@code catch} cannot save them — it swallows
     * the exception and then the commit throws {@code UnexpectedRollbackException} anyway. That is exactly what
     * happened the first time this ran, and it is worth stating plainly: <b>catching an exception does not
     * un-mark a transaction for rollback.</b> Resilience needs a transaction boundary, not a try/catch.
     *
     * @param command what happened
     * @return the notification if one was created, empty when a gate suppressed it or it already existed
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.REQUIRES_NEW)
    public Optional<NotificationEntity> notify(Notify command) {
        UUID recipientId = command.recipientId();
        UUID actorId = command.actorId();

        if (recipientId == null) {
            return Optional.empty();
        }

        // 1. Self.
        if (actorId != null && actorId.equals(recipientId)) {
            return Optional.empty();
        }

        // 2. Block, bidirectional.
        if (actorId != null && socialGraph.blockedEitherWay(actorId, recipientId)) {
            log.debug("Suppressed {} to {}: blocked pair", command.category(), recipientId);
            return Optional.empty();
        }

        Instant now = clock.instant();

        // Idempotency. The drain worker delivers at least once, so the same event can arrive twice; without
        // this the recipient is told about one comment twice.
        //
        // Two branches, because `actorId = :actorId` is never true for a null actor in SQL. The previous version
        // guarded the whole check on `actorId != null`, which meant every system notification — event reminders,
        // verification decisions, and now security alerts and enforcement notices — had no duplicate protection
        // at all. The guard read as deliberate, which is how it survived.
        if (command.targetId() != null) {
            boolean duplicate = actorId != null
                    ? notifications.exists(recipientId, command.category(), actorId, command.targetId())
                    : notifications.existsSystemNotification(
                            recipientId, command.category(), command.targetId());
            if (duplicate) {
                log.debug("Suppressed duplicate {} to {} for target {}",
                        command.category(), recipientId, command.targetId());
                return Optional.empty();
            }
        }

        // 3. The recipient's own preference.
        //
        // After the block and the duplicate check, before the budget. That ordering is not incidental:
        //
        //   - after the block, because a blocked actor must not learn anything from the response, and a
        //     preference lookup is a read the block should have already short-circuited;
        //   - before the budget, because a category the recipient has turned off must not CONSUME their
        //     per-pair budget. Spending it on a notification nobody will see would let an actor exhaust a
        //     target's budget through a muted category and thereby suppress the categories they do want.
        //
        // Critical categories are exempt inside the check itself, without reading anything, so a database
        // failure cannot suppress a security alert.
        if (!preferenceCheck.allowsInApp(recipientId, command.category())) {
            log.debug("Suppressed {} to {}: recipient's preference", command.category(), recipientId);
            return Optional.empty();
        }

        // 3b. Content from a person the recipient restricts or limits, or content matching a muted keyword.
        //
        // After the preference check and before the budget, for the preference check's own reason: a
        // notification nobody will see must not spend the per-pair budget. Only the content categories —
        // someone else's words about or at the recipient — and never a critical one.
        if (actorId != null && !command.category().isCritical() && suppressedForContent(command)) {
            return Optional.empty();
        }

        // 4. Critical categories bypass the budget entirely.
        if (!command.category().isCritical() && actorId != null
                && !budgets.tryConsume(actorId, recipientId, now)) {
            log.info("Suppressed {} from {} to {}: per-pair budget exhausted",
                    command.category(), actorId, recipientId);
            return Optional.empty();
        }

        // 5. Grouping. A groupable category collapses many actors onto one row.
        UUID groupId = null;
        if (command.category().isGroupable() && actorId != null && command.targetId() != null) {
            var result = groups.record(recipientId, command.category(), command.targetType(),
                    command.targetId(), actorId, now);
            if (!result.created()) {
                // An open group already represents this target. Incrementing it is the whole update; adding
                // another notification row would put the badge back to one-per-actor and undo the grouping.
                log.debug("Added actor {} to notification group {}", actorId, result.groupId());
                return Optional.empty();
            }
            groupId = result.groupId();
        }

        return Optional.of(persist(command, groupId, now));
    }

    /**
     * The categories whose target is another person's words addressed to, or about, the recipient.
     *
     * <p>{@code REACTION} is deliberately absent: its target is the recipient's own content, so a keyword match
     * would be the recipient muting their own words.
     */
    private static final java.util.Set<NotificationCategory> CONTENT_CATEGORIES =
            java.util.EnumSet.of(NotificationCategory.MENTION, NotificationCategory.COMMENT,
                    NotificationCategory.REPLY,
                    // An entry in the recipient's event thread is somebody's words addressed to them, like a
                    // comment on their post: restrict and COMMENTS limits apply. Its target is the event, which
                    // has no text source, so keyword muting does not.
                    NotificationCategory.EVENT_DISCUSSION);

    /**
     * Stage 3b, in cost order: restriction (one indexed read), interaction limit (one, usually a miss), keyword
     * mute (one read for the keywords, a second for the text only when there are keywords).
     *
     * <ul>
     *   <li><b>Restrict.</b> The recipient restricts the actor: their comments, replies and mentions do not ping
     *       the recipient. The actor cannot observe this — they are never told whether anybody was notified.</li>
     *   <li><b>Limits.</b> The recipient's interaction limits cover the actor: mentions for {@code MENTIONS},
     *       comments and replies for {@code COMMENTS}. (A comment on the recipient's own post from a limited
     *       account is already held and never announced; this also covers replies elsewhere and story
     *       mentions.)</li>
     *   <li><b>Keywords.</b> The target's text matches one of the recipient's muted keywords, whole-word and
     *       case- and accent-insensitive ({@code MutedKeywordMatcher}). The text is read through the owning
     *       module's {@code NotificationTextSource}, matched, and dropped.</li>
     * </ul>
     */
    boolean suppressedForContent(Notify command) {
        if (!CONTENT_CATEGORIES.contains(command.category())) {
            return false;
        }
        UUID recipientId = command.recipientId();
        UUID actorId = command.actorId();

        if (socialGraph.restricts(recipientId, actorId)) {
            log.debug("Suppressed {} to {}: the recipient restricts the actor", command.category(), recipientId);
            return true;
        }

        com.nexora.socialgraph.api.InteractionLimits.Surface surface =
                command.category() == NotificationCategory.MENTION
                        ? com.nexora.socialgraph.api.InteractionLimits.Surface.MENTIONS
                        : com.nexora.socialgraph.api.InteractionLimits.Surface.COMMENTS;
        if (interactionLimits.limits(recipientId, actorId, surface)) {
            log.debug("Suppressed {} to {}: the recipient's interaction limits", command.category(), recipientId);
            return true;
        }

        com.nexora.notifications.api.NotificationTextSource source =
                command.targetType() == null ? null : textSources.get(command.targetType());
        if (source == null || command.targetId() == null) {
            return false;
        }
        com.nexora.socialgraph.api.MutedKeywordMatcher muted = mutedKeywords.matcherFor(recipientId,
                com.nexora.socialgraph.api.MutedKeywords.Surface.NOTIFICATIONS);
        if (muted.isEmpty()) {
            return false;
        }
        boolean matches = source.textOf(command.targetId()).map(muted::matches).orElse(false);
        if (matches) {
            // Never the keyword or the text: which word somebody muted is as sensitive as the word itself.
            log.debug("Suppressed {} to {}: matches a muted keyword", command.category(), recipientId);
        }
        return matches;
    }

    /**
     * Writes the row.
     *
     * <p>{@code groupId} is set <b>before</b> the save, not after. That is not style. This entity has an
     * assigned composite id and no version, so Spring Data's {@code save} takes the {@code merge} path and
     * returns a <em>different</em>, managed instance — mutating the object that was passed in afterwards
     * changes a detached copy and is silently discarded at commit. The first version of this method did exactly
     * that, and every grouped notification came back with a null {@code groupId}.
     *
     * <p>The returned instance is the managed one, for the same reason.
     */
    private NotificationEntity persist(Notify command, UUID groupId, Instant now) {
        NotificationEntity entity = new NotificationEntity(
                Uuid7.generate(),
                command.recipientId(),
                command.category(),
                command.actorId(),
                command.targetType(),
                command.targetId(),
                command.payloadJson(),
                now);
        if (groupId != null) {
            entity.attachToGroup(groupId);
        }

        NotificationEntity saved = notifications.save(entity);
        // Quiet: a cache that cannot be reached must not cost the recipient the notification. The 30 s TTL bounds
        // a lost eviction, and the after-completion repeat stops a racing badge poll caching the pre-commit count.
        com.nexora.platform.cache.UnreadCounts.evictQuietly(cache,
                com.nexora.platform.cache.UnreadCounts.NOTIFICATIONS, List.of(saved.getRecipientId()));
        // Same transaction as the row: a notification that commits has its push and email queued, and one that
        // rolls back has neither. See NotificationDeliveryService.
        deliveries.enqueue(saved);
        log.debug("Notified {} of {} by {}", command.recipientId(), command.category(),
                command.actorId());
        // The durable fact, in the row's transaction. Not a second realtime path: announce() below is the only
        // notice, and no consumer of NotificationCreated may publish another (see NotificationEvents).
        if (events != null) {
            events.publish(new com.nexora.notifications.api.NotificationEvents.NotificationCreated(
                    null, saved.getId(), saved.getRecipientId(), saved.getCategory().name(), saved.getActorId(),
                    saved.getTargetType(), saved.getTargetId(), now));
        }
        announce(saved);
        return saved;
    }

    /**
     * Nudges the recipient's connected clients so the badge moves without a poll.
     *
     * <h2>Why this is a bus notice and not a domain event</h2>
     * A domain event is how a module tells another module something happened, durably, and the outbox exists so
     * that such a fact cannot be lost. This is neither: it carries no information a client cannot get from
     * {@code GET /notifications/unread-count}, and losing it costs a badge that updates a moment later. Putting
     * it through the outbox would mean a durable row, a drain cycle and a handler for a message whose entire
     * value is that it is immediate.
     *
     * <p>The line that must not be crossed is the other direction: nothing may <b>depend</b> on this arriving.
     * The gateway recomputes a current, visible unread count before delivering an authorized receipt; a dropped
     * notice is invisible by the next REST refresh.
     *
     * <h2>After commit, not before</h2>
     * {@code notify} runs in {@code REQUIRES_NEW}, so this method is inside an uncommitted transaction. Publishing
     * here directly would announce a notification that a later constraint violation rolls back, leaving a client
     * showing a count for a row that does not exist. Registering an after-commit callback costs nothing and makes
     * the notice mean what it says. When there is no transaction — which should not happen, but a future caller
     * may change that — it publishes immediately rather than silently doing nothing.
     */
    private void announce(NotificationEntity saved) {
        UUID recipientId = saved.getRecipientId();
        // The gateway rehydrates this subject through the live block and ownership gates at delivery.
        // Never put even the subject id, a stale count or a category in data; older gateways forward data
        // verbatim, and will see only an empty refresh hint during a rolling upgrade.
        Runnable publish = () -> bus.publish(new RealtimeNotice("NOTIFICATION",
                RealtimeChannel.user(recipientId).name(), saved.getId(), null,
                java.util.Map.of()));

        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            publish.run();
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                publish.run();
            }
        });
    }

    // ------------------------------------------------------------------ read

    // Deliberately use the primary transaction: a configured read replica must not outlive a
    // committed block made by the other account.
    @Transactional
    public List<NotificationEntity> list(NexoraPrincipal viewer, Collection<NotificationCategory> categories,
                                         Instant before, int limit) {
        int capped = Math.min(Math.max(limit, 1), limits.pageSizeMax());
        Limit scan = Limit.of(capped * READ_OVERFETCH);
        List<NotificationEntity> rows = categories == null || categories.isEmpty()
                ? notifications.findForRecipient(viewer.userId(), before, scan)
                : notifications.findByCategories(viewer.userId(), categories, before, scan);
        // The asynchronous block purge cleans old rows up, but it is never a permission check.
        // A tray fetched between the block commit and the consumer's next drain must withhold them.
        return visibleRows(viewer.userId(), rows).stream().limit(capped).toList();
    }

    /**
     * Stable keyset page anchored only to a returned currently visible row. A complete internal block
     * snapshot can remove withheld candidates before the bounded scan; the ordinary current read gate
     * still runs after fetching. If no visible boundary exists and more candidates may remain, report
     * temporary unavailability rather than disclose a withheld row or claim exhaustion.
     */
    @Transactional
    public Page<NotificationEntity> listPage(NexoraPrincipal viewer, Collection<NotificationCategory> categories,
                                               String encodedCursor, int limit) {
        int capped = Math.min(Math.max(limit, 1), limits.pageSizeMax());
        List<NotificationCategory> selected = categories == null ? List.of()
                : categories.stream().distinct().sorted().toList();
        String filter = SignedCursor.filterHash(selected);
        UUID recipientId = viewer.userId();
        Optional<Cursor> decoded = cursors.decode(encodedCursor, recipientId, PAGE_ENDPOINT, filter);
        int scanCap = capped * READ_OVERFETCH;
        Limit scan = Limit.of(scanCap + 1);
        Set<UUID> blockedSnapshot = completePageBlockSnapshot(recipientId);
        List<NotificationEntity> rows;
        if (decoded.isPresent()) {
            Cursor key = decoded.get();
            Instant before;
            try {
                before = Instant.parse(key.sortKey());
            } catch (DateTimeParseException ex) {
                throw new NexoraException(ErrorCode.INVALID_CURSOR);
            }
            if (blockedSnapshot.isEmpty()) {
                rows = selected.isEmpty()
                        ? notifications.findForRecipientAfterKey(recipientId, before, key.lastId(), scan)
                        : notifications.findByCategoriesAfterKey(recipientId, selected, before, key.lastId(), scan);
            } else {
                rows = selected.isEmpty()
                        ? notifications.findForRecipientAfterKeyExcluding(recipientId, blockedSnapshot, before, key.lastId(), scan)
                        : notifications.findByCategoriesAfterKeyExcluding(recipientId, selected, blockedSnapshot,
                                before, key.lastId(), scan);
            }
        } else if (blockedSnapshot.isEmpty()) {
            rows = selected.isEmpty() ? notifications.findForRecipientFirstPage(recipientId, scan)
                    : notifications.findByCategoriesFirstPage(recipientId, selected, scan);
        } else {
            rows = selected.isEmpty()
                    ? notifications.findForRecipientFirstPageExcluding(recipientId, blockedSnapshot, scan)
                    : notifications.findByCategoriesFirstPageExcluding(recipientId, selected, blockedSnapshot, scan);
        }
        if (rows.stream().anyMatch(row -> !recipientId.equals(row.getRecipientId()))) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        boolean rawMore = rows.size() > scanCap;
        List<NotificationEntity> window = rawMore ? rows.subList(0, scanCap) : rows;
        List<NotificationEntity> visible = visibleRows(recipientId, window);
        List<NotificationEntity> result = visible.size() > capped ? visible.subList(0, capped) : visible;
        boolean more = visible.size() > capped || rawMore;
        if (more && result.isEmpty()) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        // Preserve exact database instant precision; never encode a withheld row's ID or timestamp.
        NotificationEntity anchor = more ? result.getLast() : null;
        String next = anchor == null ? null : cursors.encode(new Cursor(anchor.getCreatedAt().toString(),
                anchor.getId(), recipientId, PAGE_ENDPOINT, filter, clock.instant()));
        return Page.of(result, next);
    }

    private Set<UUID> completePageBlockSnapshot(UUID recipientId) {
        try {
            SocialGraph.BlockSnapshot snapshot = socialGraph.blockSnapshot(recipientId);
            if (snapshot != null && snapshot.complete()) return snapshot.accountIds();
        } catch (RuntimeException unavailable) {
            // An unavailable optimization must not replace the authoritative per-row read gate below.
        }
        return Set.of();
    }

    private List<NotificationEntity> visibleRows(UUID recipientId, List<NotificationEntity> rows) {
        Set<UUID> actorIds = rows.stream()
                .filter(row -> recipientId.equals(row.getRecipientId()))
                .map(NotificationEntity::getActorId)
                .filter(java.util.Objects::nonNull)
                .collect(Collectors.toSet());
        Set<UUID> blocked = actorIds.isEmpty() ? Set.of() : socialGraph.blockedAmong(recipientId, actorIds);
        return rows.stream()
                .filter(row -> recipientId.equals(row.getRecipientId()))
                .filter(row -> row.getActorId() == null || !blocked.contains(row.getActorId()))
                .toList();
    }

    /**
     * The badge count, through {@code unread:notifications:<viewerId>} (30 s). The most-polled read in the product;
     * every write that moves it evicts it (create, read, read-all, block purge, erasure).
     */
    @Transactional
    public long unreadCount(NexoraPrincipal viewer) {
        return unreadCounter.cached(viewer.userId());
    }

    /** Group detail, on the primary for the same current block guarantee as the tray. */
    @Transactional
    public Optional<NotificationGroup> group(NexoraPrincipal viewer, UUID groupId) {
        var owned = groups.lockOwnedComplete(groupId, viewer.userId());
        if (owned.isEmpty()) return Optional.empty();
        try {
            var snapshot = socialGraph.blockSnapshot(viewer.userId());
            if (snapshot != null && snapshot.complete()) {
                var result = groups.visibleAggregate(owned.get(), snapshot.accountIds());
                return snapshot.equals(socialGraph.blockSnapshot(viewer.userId())) ? result : Optional.empty();
            }
            var actors = groups.boundedActors(groupId, 501);
            if (actors.size() > 500) return Optional.empty();
            var excluded = socialGraph.blockedAmong(viewer.userId(), actors);
            if (excluded == null) return Optional.empty();
            var result = groups.visibleAggregate(owned.get(), excluded);
            return excluded.equals(socialGraph.blockedAmong(viewer.userId(), actors)) ? result : Optional.empty();
        } catch (RuntimeException unavailable) {
            return Optional.empty();
        }
    }

    /**
     * Marks one notification read.
     *
     * @throws NexoraException {@code NOTIFICATION_NOT_FOUND} when it is absent or belongs to somebody else —
     *         the two indistinguishable, so an id cannot be probed
     */
    @Transactional
    public void markRead(NexoraPrincipal viewer, UUID notificationId) {
        NotificationEntity entity = notifications.findOwned(notificationId, viewer.userId())
                .filter(row -> viewer.userId().equals(row.getRecipientId()))
                .filter(row -> row.getActorId() == null
                        || !socialGraph.blockedEitherWay(viewer.userId(), row.getActorId()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOTIFICATION_NOT_FOUND));

        Instant now = clock.instant();
        entity.markOpened(now);
        com.nexora.platform.cache.UnreadCounts.evictQuietly(cache,
                com.nexora.platform.cache.UnreadCounts.NOTIFICATIONS, List.of(viewer.userId()));

        // Closing the group means the next actor starts a fresh one. After you have read "12 people reacted",
        // the thirteenth is new information rather than a correction to a number you already saw.
        if (entity.getGroupId() != null) {
            groups.close(entity.getGroupId(), now);
        }
    }

    /** Marks the whole tray read. Returns how many were unread. */
    @Transactional
    public int markAllRead(NexoraPrincipal viewer) {
        Instant now = clock.instant();
        int marked = unreadCounter.markVisibleRead(viewer.userId(), now);
        com.nexora.platform.cache.UnreadCounts.evictQuietly(cache,
                com.nexora.platform.cache.UnreadCounts.NOTIFICATIONS, List.of(viewer.userId()));
        groups.closeAllOpen(viewer.userId(), now);
        log.info("Marked {} notification(s) read for {}", marked, viewer.userId());
        return marked;
    }

    /**
     * What to notify somebody about.
     *
     * @param recipientId who is told
     * @param actorId     who caused it; null for a system notification
     * @param targetType  {@code POST} | {@code COMMENT} | {@code USER}, for rendering and for grouping
     * @param targetId    the thing it is about
     * @param payloadJson ids and counts only, never text. See {@link NotificationEntity}
     */
    public record Notify(
            UUID recipientId,
            NotificationCategory category,
            UUID actorId,
            String targetType,
            UUID targetId,
            String payloadJson
    ) {
        public static Notify of(UUID recipientId, NotificationCategory category, UUID actorId,
                                String targetType, UUID targetId) {
            return new Notify(recipientId, category, actorId, targetType, targetId, null);
        }

        /**
         * As {@link #of}, plus a payload of related ids.
         *
         * <p>For the notifications that carry an <em>action</em> rather than only a destination. A friend request
         * is the example: the tray row has accept and decline buttons, both of which take a request id that is
         * not the {@code targetId} — the target has to stay the requester so that stage 2's duplicate guard keeps
         * counting per person rather than per request.
         *
         * <h2>Values are {@link UUID}, and that is the point</h2>
         * The column's contract is "ids and counts only, never text" ({@link NotificationEntity}), and a
         * {@code Map<String, String>} signature would leave that contract to be remembered by every caller. A
         * {@code UUID} cannot carry a post body, a display name, or a quotation mark, which is also what makes
         * building the JSON by concatenation safe here rather than merely convenient: both halves of every pair
         * are constrained, the keys by being compile-time literals in this file's callers and the values by
         * {@link UUID#toString()}. A {@code String} value would make that reasoning false and the concatenation
         * an injection.
         *
         * @throws IllegalArgumentException if {@code ids} is empty — a caller asking for an empty payload wants
         *                                  {@link #of}, and writing {@code "{}"} into the column would make
         *                                  "no payload" and "an empty payload" two different things on the wire
         */
        public static Notify withIds(UUID recipientId, NotificationCategory category, UUID actorId,
                                     String targetType, UUID targetId, Map<String, UUID> ids) {
            if (ids.isEmpty()) {
                throw new IllegalArgumentException("withIds requires at least one id; use of() instead");
            }
            String json = ids.entrySet().stream()
                    .filter(e -> e.getValue() != null)
                    .map(e -> "\"" + e.getKey() + "\":\"" + e.getValue() + "\"")
                    .collect(Collectors.joining(",", "{", "}"));
            return new Notify(recipientId, category, actorId, targetType, targetId, json);
        }

        /**
         * A notification with no acting account.
         *
         * <p>For the cases where nothing a person did caused it: an event reminder, which a clock raised, and a
         * verification decision, where naming the reviewing staff account would put an individual's identity in
         * front of somebody who may be unhappy with the outcome.
         *
         * <p>A null actor is what makes this work rather than a special case: the self-check is
         * {@code actorId != null && actorId.equals(recipientId)}, so a system notification addressed to the person it
         * concerns is not mistaken for somebody notifying themselves. That is load-bearing for event reminders,
         * whose recipient <em>is</em> the subject — an actor of "the recipient" would be silently dropped.
         *
         * <p>The cost is that grouping does not apply: {@code notify} groups only when there is an actor, because a
         * group is "N people did X". A system notification is one fact from the platform, so there is nothing to
         * collapse.
         */
        public static Notify system(UUID recipientId, NotificationCategory category,
                                    String targetType, UUID targetId) {
            return new Notify(recipientId, category, null, targetType, targetId, null);
        }
    }
}
