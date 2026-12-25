package com.nexora.users.domain;

import com.nexora.platform.account.AccountErasure;
import com.nexora.platform.account.AccountTombstone;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.users.api.AccountLifecycleEvents;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.DeletionRecordStore;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Runs account deletions once their grace period has elapsed.
 *
 * <h2>The saga is resumable and has no progress table</h2>
 * A request moves to {@code IN_PROGRESS} before the first participant runs and to a terminal state only after the
 * seal. A crash anywhere in between leaves it {@code IN_PROGRESS}, and {@link #resumeStalled()} picks it up and runs
 * <em>every</em> participant again from the start.
 *
 * <p>Re-running everything is the deliberate alternative to tracking progress. A progress table is a second record
 * of what has happened, which can be wrong, and being wrong in the optimistic direction means data that was never
 * erased is recorded as erased — the exact failure this whole path exists to prevent. Every participant is required
 * to be idempotent, so a second pass over finished work deletes nothing and costs one index probe per table.
 *
 * <h2>One transaction per participant, not one for the saga</h2>
 * Erasing an active account touches a large number of rows across most of the schema's hottest tables. A single
 * transaction would hold locks on all of them for the whole run. The cost of splitting them is that a failure leaves
 * a partially erased account — which is acceptable precisely because the saga resumes, and unacceptable only if it
 * did not.
 *
 * <h2>A failed participant stops the saga for that account</h2>
 * It does not skip ahead. If {@code media} cannot reach object storage, continuing to the seal would produce a
 * tombstone — a permanent record saying the deletion completed — while the person's photographs are still in a
 * bucket. Stopping leaves the request {@code IN_PROGRESS} and visible, and the {@code nexora_deletion_stalled}
 * gauge is what makes it visible.
 *
 * <h2>What this worker does not do</h2>
 * It does not notify the person that their deletion finished. There is a {@code DATA_REQUEST_READY} notification
 * category and no delivery channel that reaches a deleted account — their email row was erased by the
 * {@code identity} participant, and their in-app notifications went with the account. Sending a completion email
 * would require keeping the address specifically in order to tell them we had deleted it, which is a retention we
 * would have to justify to satisfy a courtesy. The completion record is instead available before the fact: the date,
 * the horizon and the retention list are all visible from {@code GET /api/v1/users/me/data-requests} throughout the
 * grace period. Recorded in {@code TODO.md}.
 */
/*
 * The kill switch is the @ConditionalOnProperty below and nothing else. Setting
 * nexora.users.deletion.enabled=false means this bean is never created, so its schedules never
 * register. An earlier revision additionally checked an `enabled` field at the top of each scheduled
 * method; the field did not exist and the class did not compile. Do not reintroduce the check — a
 * second switch that can disagree with the first is worse than one, and on this path "disagree" means
 * either deleting accounts an operator has paused or silently never deleting any.
 */
@Component
@ConditionalOnProperty(name = "nexora.users.deletion.enabled", matchIfMissing = true)
public class AccountDeletionWorker {

    private static final Logger log = LoggerFactory.getLogger(AccountDeletionWorker.class);

    /** How many deletions to take per pass. Small: each one is a large amount of work. */
    private static final int BATCH = 5;

    /**
     * How long an {@code IN_PROGRESS} request may sit before it is treated as abandoned.
     *
     * <p>Thirty minutes. Long enough that a genuinely slow deletion of a very large account is not restarted while
     * still running — restarting it would be harmless but wasteful — and short enough that a crashed pod does not
     * leave somebody half-deleted overnight.
     */
    private static final Duration STALLED_AFTER = Duration.ofMinutes(30);

    private final DataRequestRepository requests;
    private final List<AccountErasure> participants;
    private final AccountTombstone tombstone;
    private final DeletionRecordStore records;
    private final NotificationPreferenceService notificationPreferences;
    private final DomainEventPublisher events;
    private final Clock clock;

    /**
     * {@code REQUIRES_NEW}, for every status write.
     *
     * <p>An explicit template rather than {@code @Transactional} on the status methods. They are called on
     * {@code this} from {@link #process}, which the scheduler reaches directly, so an annotation on them never passes
     * through the Spring proxy and is inert. They carried {@code @Transactional(REQUIRES_NEW)} for a long time and
     * ran in auto-commit — harmless for a single save, fatal for {@link #completeAndAnnounce}, whose outbox append
     * refuses to run without a transaction. That is why {@code UserDeleted} could not be published before.
     */
    private final TransactionTemplate statusTransaction;

    /**
     * Held rather than derived at registration time.
     *
     * <p>{@code MeterRegistry#gauge(name, number)} keeps a <em>weak</em> reference to the value, so a gauge
     * registered against a local variable is collected and silently never updates again. This codebase has been
     * caught by that; the pattern here is a field plus a one-shot registration.
     */
    private final AtomicLong stalledCount = new AtomicLong();
    private final AtomicLong dueCount = new AtomicLong();
    private boolean gaugesRegistered;

    private final MeterRegistry meterRegistry;

    public AccountDeletionWorker(DataRequestRepository requests,
                                 List<AccountErasure> participants,
                                 AccountTombstone tombstone,
                                 DeletionRecordStore records,
                                 NotificationPreferenceService notificationPreferences,
                                 DomainEventPublisher events,
                                 PlatformTransactionManager transactionManager,
                                 MeterRegistry meterRegistry,
                                 Clock clock) {
        this.requests = requests;
        // Sorted once at construction. Sorting per run would be harmless but would make the order look like
        // something that could vary between passes, and it must not.
        this.participants = participants.stream()
                .sorted(Comparator.comparingInt(AccountErasure::order)
                        .thenComparing(AccountErasure::participantName))
                .toList();
        this.tombstone = tombstone;
        this.records = records;
        this.notificationPreferences = notificationPreferences;
        this.events = events;
        this.statusTransaction = new TransactionTemplate(transactionManager);
        this.statusTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.meterRegistry = meterRegistry;
        this.clock = clock;

        log.info("Account deletion worker configured with {} participant(s): {}",
                this.participants.size(),
                this.participants.stream().map(AccountErasure::participantName).toList());
    }

    /**
     * Runs deletions whose grace period has elapsed.
     *
     * <p>Fixed delay rather than a fixed rate: a pass that takes longer than the interval must not have the next one
     * start on top of it, because two workers running the same participants concurrently would be doing the same
     * deletes twice and deadlocking on the same rows.
     */
    @Scheduled(fixedDelayString = "${nexora.workers.deletion-interval:PT5M}")
    public void runDueDeletions() {
        registerGauges();

        Instant now = clock.instant();
        List<DataRequestEntity> due = requests.findDueDeletions(now, Limit.of(BATCH));
        dueCount.set(due.size());

        for (DataRequestEntity request : due) {
            process(request);
        }
    }

    /**
     * Picks up deletions that started and did not finish.
     *
     * <p>Separate schedule from the due queue so that a permanently failing deletion cannot starve the queue: if it
     * were the same pass, one account whose media bucket is unreachable would be retried at the front of every batch
     * forever and nobody else's deletion would run.
     */
    @Scheduled(fixedDelayString = "${nexora.workers.deletion-resume-interval:PT15M}")
    public void resumeStalled() {
        registerGauges();

        Instant cutoff = clock.instant().minus(STALLED_AFTER);
        List<DataRequestEntity> stalled = requests.findStalledDeletions(cutoff, Limit.of(BATCH));
        stalledCount.set(stalled.size());

        if (!stalled.isEmpty()) {
            log.warn("Resuming {} stalled account deletion(s)", stalled.size());
        }
        for (DataRequestEntity request : stalled) {
            process(request);
        }
    }

    // ------------------------------------------------------------------ the saga

    /**
     * Runs one deletion end to end.
     *
     * <p>Not transactional itself. Each participant manages its own, and this method is the coordinator that must
     * survive a participant rolling back.
     */
    void process(DataRequestEntity request) {
        java.util.UUID userId = request.getUserId();
        java.util.UUID requestId = request.getId();
        Instant startedAt = clock.instant();

        if (!claimInProgress(requestId, startedAt)) {
            // A candidate can become cancelled, finished or freshly claimed after the queue read.
            // No participant may run unless this transaction won the current-state claim.
            log.debug("Deletion {} is no longer eligible to run", requestId);
            return;
        }
        log.info("Starting deletion {} for account {}", requestId, userId);

        Map<String, Integer> rowsByParticipant = new LinkedHashMap<>();
        List<AccountErasure.Retention> retained = new ArrayList<>();

        for (AccountErasure participant : participants) {
            String name = participant.participantName();
            try {
                AccountErasure.Result result = participant.erase(userId);
                rowsByParticipant.put(name, result.rowsRemoved());
                retained.addAll(result.retained());
                meterRegistry.counter("nexora_deletion_participant_rows_total",
                        "participant", name).increment(result.rowsRemoved());
            } catch (RuntimeException e) {
                // Stop. Do not seal, do not mark complete. See the class comment.
                meterRegistry.counter("nexora_deletion_participant_failures_total",
                        "participant", name).increment();
                log.error("Deletion {} stopped: participant {} failed. The request stays IN_PROGRESS "
                        + "and will be retried.", requestId, name, e);
                recordFailure(requestId, "Participant " + name + " failed: " + e.getClass().getSimpleName());
                return;
            }
        }

        // Notification preferences are removed through the service rather than only by the participant's table
        // delete, because the service owns the in-memory shape and a future cache would be invalidated here. The
        // participant's delete is what actually removes the row; this is a no-op today and the hook for when it is
        // not. Idempotent either way.
        notificationPreferences.deleteFor(userId);

        Instant completedAt = clock.instant();

        // The seal is last and is the point of no return: it removes the account row and writes the permanent
        // record. Everything before it is repeatable.
        tombstone.seal(new AccountTombstone.SealCommand(
                userId,
                requestId,
                request.getCreatedAt(),
                completedAt,
                DeletionRecordStore.backupHorizonFor(request.getCreatedAt()),
                List.copyOf(retained)));

        records.registerForReplay(userId, requestId, request.getCreatedAt(), completedAt,
                rowsByParticipant, retained);
        records.recordRetentions(requestId, retained);

        // PARTIALLY_FULFILLED when anything was retained. Recording it as COMPLETED would make the record claim we
        // deleted everything, which is exactly the claim the retention list exists to avoid making.
        boolean partial = !retained.isEmpty();
        try {
            complete(requestId, userId, completedAt, partial);
        } catch (RuntimeException e) {
            // The status change and the UserDeleted append rolled back together, so the request is still
            // IN_PROGRESS and no consumer has been told anything. resumeStalled re-runs the (idempotent) saga and
            // tries the completion again; what must not happen is a COMPLETED row with no event, or the reverse.
            meterRegistry.counter("nexora_deletion_completion_failures_total").increment();
            log.error("Deletion {} sealed but could not be marked complete; it stays IN_PROGRESS and will be "
                    + "resumed.", requestId, e);
            recordFailure(requestId, "Completion failed: " + e.getClass().getSimpleName());
            return;
        }

        int totalRows = rowsByParticipant.values().stream().mapToInt(Integer::intValue).sum();
        meterRegistry.counter("nexora_deletion_completed_total",
                "outcome", partial ? "partial" : "full").increment();

        log.info("Deletion {} finished for account {}: {} row(s) across {} participant(s), "
                        + "{} retention(s), status {}",
                requestId, userId, totalRows, rowsByParticipant.size(), retained.size(),
                partial ? "PARTIALLY_FULFILLED" : "COMPLETED");
    }

    // ------------------------------------------------------------------ status writes
    //
    // Each in its own transaction, REQUIRES_NEW, so that a status write survives whatever the participants did.
    // A deletion that failed and could not record that it failed is one nobody will find.
    //
    // Opened through statusTransaction, never through @Transactional: these are self-invoked (see the field).

    boolean claimInProgress(java.util.UUID requestId, Instant now) {
        return Boolean.TRUE.equals(statusTransaction.execute(status ->
                requests.findByIdForUpdate(requestId).map(request -> {
                    // The queue read was only a hint. Re-check under the row lock shared with cancellation
                    // and staff updates, including whether another worker claimed it in the meantime.
                    if (request.getRequestType() != DataRequestEntity.RequestType.DELETION) {
                        return false;
                    }
                    boolean due = request.getStatus() == DataRequestEntity.Status.VERIFIED
                            && request.isGraceElapsed(now);
                    boolean stalled = request.getStatus() == DataRequestEntity.Status.IN_PROGRESS
                            && request.getStartedAt() != null
                            && request.getStartedAt().isBefore(now.minus(STALLED_AFTER));
                    if (!due && !stalled) {
                        return false;
                    }
                    request.markInProgress(now);
                    requests.save(request);
                    return true;
                }).orElse(false)));
    }

    void recordFailure(java.util.UUID requestId, String reason) {
        statusTransaction.executeWithoutResult(status ->
                requests.findByIdForUpdate(requestId)
                        .filter(request -> request.getStatus() == DataRequestEntity.Status.IN_PROGRESS)
                        .ifPresent(request -> {
                            // Deliberately NOT markFailed(): REJECTED is terminal, but a participant failure is
                            // a retry rather than a refusal. Record only the reason for the person and support.
                            request.recordAttemptFailure(reason);
                            requests.save(request);
                        }));
    }

    /** Marks the request terminal and appends {@code UserDeleted}, atomically. Throws if either fails. */
    void complete(java.util.UUID requestId, java.util.UUID userId, Instant now, boolean partial) {
        statusTransaction.executeWithoutResult(status -> completeAndAnnounce(requestId, userId, now, partial));
    }

    /**
     * The body of the completion transaction. Not annotated and must only be called inside
     * {@link #statusTransaction}; {@code DomainEventPublisher} throws otherwise, which is the guard.
     *
     * <p>Publishes only on the transition into a terminal state. A request that is already terminal (a resume that
     * raced a completion on another pod) is left alone and announces nothing, so consumers see one
     * {@code UserDeleted} per deletion rather than one per pass.
     */
    void completeAndAnnounce(java.util.UUID requestId, java.util.UUID userId, Instant now, boolean partial) {
        requests.findByIdForUpdate(requestId).ifPresent(request -> {
            if (request.getStatus().isTerminal()) {
                log.info("Deletion {} is already {}; not completing it again", requestId, request.getStatus());
                return;
            }
            request.markCompleted(now, partial);
            requests.save(request);
            events.publish(AccountLifecycleEvents.UserDeleted.of(userId, requestId, partial, now));
        });
    }

    private synchronized void registerGauges() {
        if (gaugesRegistered) {
            return;
        }
        meterRegistry.gauge("nexora_deletion_stalled", stalledCount);
        meterRegistry.gauge("nexora_deletion_due", dueCount);
        gaugesRegistered = true;
    }
}
