package com.nexora.stories.domain;

import com.nexora.media.api.MediaAccess;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.stories.api.StoryEvents;
import com.nexora.stories.infrastructure.StoryHighlightItemRepository;
import com.nexora.stories.infrastructure.StoryRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Announces expiry, then archives.
 *
 * <h2>Expiry is not enforced by this worker, and that distinction matters</h2>
 * A story stops being readable the moment {@code expires_at} passes, because
 * {@link StoryVisibility} compares it against the clock on every read. So a worker outage cannot leak an
 * expired story — the gate is synchronous and the worker is bookkeeping.
 *
 * <p>What the worker does is two things the gate cannot:
 *
 * <ol>
 *   <li><b>Publish {@code StoryRemoved}</b> when a story crosses its expiry, so consumers holding it in a
 *       cache or an index can drop it. Without this a search document or a tray cache would serve an expired
 *       story until something else evicted it.</li>
 *   <li><b>Archive</b> once the seven-day author-only window has closed, which releases the media asset so
 *       storage is reclaimed.</li>
 * </ol>
 *
 * <h2>The event needs a watermark, not a scan</h2>
 * "Which stories expired since I last looked" cannot be answered by a predicate on the row alone — there is
 * no {@code expiry_announced} column and adding one would be a write per story. Instead the worker keeps the
 * previous run's instant in memory and queries the half-open window {@code (lastRun, now]}.
 *
 * <p>The consequence is stated plainly because it is a real limitation: a restart loses the watermark, and
 * the first pass after one announces nothing for the gap. That is acceptable precisely because expiry is
 * enforced at read time — a missed announcement costs a stale cache entry, not a visible expired story. The
 * alternative (a column, an index and a write per story) would buy exactness for a signal whose only
 * consumers are caches.
 */
@Component
public class StoryExpiryWorker {

    private static final Logger log = LoggerFactory.getLogger(StoryExpiryWorker.class);

    /** Stories announced per pass. Bounded so one backlog cannot hold a transaction open. */
    private static final Limit ANNOUNCE_BATCH = Limit.of(500);

    /** Stories archived per pass. Smaller, because each one detaches media. */
    private static final Limit ARCHIVE_BATCH = Limit.of(200);

    /**
     * How far back the first pass after a restart looks.
     *
     * <p>Deliberately short. A long window would announce a flood of removals for stories that expired while
     * the process was down and whose consumers have long since evicted them, which is noise rather than
     * repair.
     */
    private static final Duration COLD_START_WINDOW = Duration.ofMinutes(5);

    private final StoryRepository stories;
    private final StoryHighlightItemRepository highlightItems;
    private final MediaAccess media;
    private final DomainEventPublisher events;
    /**
     * One transaction per pass, opened explicitly.
     *
     * <p>An explicit template rather than {@code @Transactional} on the pass methods, for the reason
     * {@link com.nexora.platform.event.OutboxDrainWorker} records: {@link #run} calls them on {@code this}, a
     * self-invocation never passes through the Spring proxy, and the annotation was therefore inert.
     *
     * <p>{@link #announceExpired} publishes to the outbox, and {@code DomainEventPublisher} refuses to append
     * outside a transaction — so that pass threw on every run that found an expired story, was swallowed by
     * {@code run}'s own {@code catch}, and logged at WARN once a minute. No {@code StoryRemoved(EXPIRED)} had ever
     * been published. {@link #archiveOld} was worse in a quieter way: its writes were auto-committed one statement
     * at a time, so the detach-then-flag ordering its own comment relies on had no transaction to make it atomic.
     *
     * <p>{@code REQUIRES_NEW}, matching the drain worker.
     */
    private final TransactionTemplate passTransaction;
    private final Clock clock;

    /** The previous pass's instant. In memory on purpose — see the class comment. */
    private volatile Instant watermark;

    public StoryExpiryWorker(StoryRepository stories,
                             StoryHighlightItemRepository highlightItems,
                             MediaAccess media,
                             DomainEventPublisher events,
                             PlatformTransactionManager transactions,
                             Clock clock) {
        this.stories = stories;
        this.highlightItems = highlightItems;
        this.media = media;
        this.events = events;
        this.passTransaction = new TransactionTemplate(transactions);
        this.passTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.clock = clock;
    }

    /**
     * One pass: announce, then archive.
     *
     * <p>Every minute. Not every second: the only consumer of the announcement is a cache, and a story that
     * has been unreadable for up to sixty seconds is already unreadable. Archiving is on the same schedule
     * because it is cheap when there is nothing to do — one indexed query against a partial index.
     */
    @Scheduled(fixedDelayString = "${nexora.stories.expiry-interval:PT1M}")
    public void run() {
        try {
            passTransaction.executeWithoutResult(status -> announceExpired());
        } catch (RuntimeException e) {
            log.warn("Story expiry announcement pass failed: {}", e.toString());
        }
        try {
            passTransaction.executeWithoutResult(status -> archiveOld());
        } catch (RuntimeException e) {
            log.warn("Story archive pass failed: {}", e.toString());
        }
    }

    /**
     * Publishes {@code StoryRemoved(EXPIRED)} for stories that crossed their expiry since the last pass.
     *
     * <p>One transaction for the batch. The publish is inside it because {@code DomainEventPublisher} appends
     * to the outbox and refuses to run outside a transaction — which is the property that makes the
     * announcement atomic with nothing, and that is fine: the outbox row is the only write.
     *
     * <p>The transaction comes from {@link #run} through {@link #passTransaction}, not from an annotation here —
     * see that field's comment for why an annotation would be inert.
     */
    public void announceExpired() {
        Instant now = clock.instant();
        Instant since = watermark == null ? now.minus(COLD_START_WINDOW) : watermark;

        List<UUID> expired = stories.findNewlyExpired(since, now, ANNOUNCE_BATCH);
        // The watermark advances whether or not anything was found, so an idle system does not accumulate a
        // widening window. It advances only after a successful read, so a failed pass is retried over the
        // same range rather than skipping it.
        watermark = now;

        if (expired.isEmpty()) {
            return;
        }
        for (UUID storyId : expired) {
            stories.findAnyById(storyId).ifPresent(story -> events.publish(new StoryEvents.StoryRemoved(
                    Uuid7.generate(), story.getId(), story.getAuthorId(),
                    StoryEvents.StoryRemoved.Reason.EXPIRED.name(), now)));
        }
        log.debug("Announced {} expired stor{}", expired.size(), expired.size() == 1 ? "y" : "ies");
    }

    /**
     * Archives stories whose author-only window has closed, releasing their media.
     *
     * <p>One bounded transaction per batch. Candidate identities are selected before the owner locks;
     * current stories and highlight associations are read only after all candidate owners are locked in
     * deterministic order. The attachment release and state-only archive update commit together.
     */
    public void archiveOld() {
        Instant now = clock.instant();
        Instant threshold = now.minus(StoryEntity.AUTHOR_WINDOW);

        List<StoryRepository.ArchiveCandidate> candidates = stories.findArchivable(threshold, ARCHIVE_BATCH);
        if (candidates.isEmpty()) {
            return;
        }
        candidates.stream().map(StoryRepository.ArchiveCandidate::getAuthorId).distinct().sorted()
                .forEach(stories::lockLifecycleOwner);
        var candidateOwners = new java.util.HashMap<UUID, UUID>();
        candidates.forEach(candidate -> candidateOwners.put(candidate.getId(), candidate.getAuthorId()));
        List<StoryEntity> archivable = stories.findAllById(candidateOwners.keySet()).stream()
                .filter(story -> story.getAuthorId().equals(candidateOwners.get(story.getId())))
                .filter(story -> !story.isDeleted() && !story.isArchived() && story.getExpiresAt().isBefore(threshold))
                .toList();
        if (archivable.isEmpty()) {
            return;
        }
        // Highlighted stories keep their media; removing the last highlight after archival releases it.
        var highlighted = new java.util.HashSet<>(highlightItems.findHighlightedAmong(
                archivable.stream().map(StoryEntity::getId).toList()));
        int archived = 0;
        for (StoryEntity story : archivable) {
            if (story.getMediaAssetId() != null && !highlighted.contains(story.getId())) {
                media.detachAll(MediaAccess.AttachmentTarget.STORY, story.getId());
            }
            archived += stories.archiveIfDue(story.getId(), story.getAuthorId(), threshold, now);
        }
        log.info("Archived {} stor{} past the author window", archived, archived == 1 ? "y" : "ies");
    }
}
