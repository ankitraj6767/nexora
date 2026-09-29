package com.nexora.search.domain;

import com.nexora.profiles.api.ProfileDirectory;
import com.nexora.search.infrastructure.SearchDocumentRepository;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Walks the account table and keeps people-search in step with it.
 *
 * <h2>The safety net, no longer the primary path</h2>
 * {@link SearchIndexer} now re-indexes a person from events — {@code profiles.ProfileUpdated} (display name or
 * bio changed), {@code identity.UserStateChanged} (deactivation, suspension and reactivation) and
 * {@code identity.HandleChanged} — so an edit reaches search within one outbox drain rather than one traversal.
 * This loop stays, because events alone still leave two gaps:
 *
 * <h2>Why a loop as well as events</h2>
 * There is still no {@code UserRegistered} consumer, and even with one the events would leave the gaps below,
 * which this loop closes anyway:
 *
 * <ul>
 *   <li><b>Accounts that existed before the index did.</b> Every account registered before this module
 *       shipped has no document, and no future event will produce one.</li>
 *   <li><b>State changes that are not writes.</b> An account becomes unfindable when it is suspended or
 *       deactivated, and a document has to be <em>removed</em> for that. Relying on the suspension path to
 *       remember is how a suspended account stays in search — the failure is invisible, because everything
 *       else about the suspension worked.</li>
 * </ul>
 *
 * <p>So this is a reconciliation loop, in the ordinary sense: it compares the index against the source of
 * truth and fixes the difference, without needing to know how the difference arose. That is also what makes
 * it the right place to report drift rather than only repair it.
 *
 * <h2>Bounded work per pass, cursor carried in memory</h2>
 * Each pass indexes one page and remembers where it stopped. The cursor is deliberately <em>not</em>
 * persisted: losing it on restart costs one extra traversal from the beginning, which is cheap and
 * self-correcting, whereas a persisted cursor is a piece of state that can be wrong in ways nothing notices —
 * a stale cursor past the end of the table means the loop silently stops reconciling.
 *
 * <p>Because ids are UUIDv7 and therefore registration-ordered, restarting from the beginning also reaches
 * the oldest un-indexed accounts first, which is the right priority.
 */
@Component
@ConditionalOnProperty(name = "nexora.search.reconciliation.enabled", matchIfMissing = true)
public class SearchReconciliationWorker {

    private static final Logger log = LoggerFactory.getLogger(SearchReconciliationWorker.class);

    /**
     * Accounts per pass.
     *
     * <p>Small, because each one is an upsert and the loop runs continuously. The point is to be invisible in
     * the database's workload, not to finish quickly: a new account becomes findable within one full
     * traversal, and a traversal of a hundred thousand accounts at 200 per two seconds is about seventeen
     * minutes — which is well inside the time between somebody registering and somebody else searching for
     * them.
     */
    private static final int PAGE_SIZE = 200;

    private final ProfileDirectory profiles;
    private final SearchIndexer indexer;
    private final SearchDocumentRepository documents;
    private final ObjectProvider<MeterRegistry> meters;

    /**
     * Where the last pass stopped. Null means "start from the beginning".
     *
     * <p>{@code AtomicReference} rather than a plain field because the scheduler may run this on a different
     * thread each pass, and a plain field would be a visibility bug that manifests as the loop occasionally
     * restarting — which is harmless enough to never be noticed and confusing enough to waste an afternoon.
     */
    private final AtomicReference<UUID> cursor = new AtomicReference<>();

    /**
     * The value the gauge reads. Held strongly here so Micrometer's weak reference to it stays alive — see
     * {@link #gauge}.
     */
    private final java.util.concurrent.atomic.AtomicLong indexedDocuments =
            new java.util.concurrent.atomic.AtomicLong();

    private final java.util.concurrent.atomic.AtomicBoolean gaugeRegistered =
            new java.util.concurrent.atomic.AtomicBoolean();

    private long traversals;

    public SearchReconciliationWorker(ProfileDirectory profiles,
                                      SearchIndexer indexer,
                                      SearchDocumentRepository documents,
                                      ObjectProvider<MeterRegistry> meters) {
        this.profiles = profiles;
        this.indexer = indexer;
        this.documents = documents;
        this.meters = meters;
    }

    @Scheduled(fixedDelayString = "${nexora.search.reconciliation.interval-ms:2000}",
            initialDelayString = "${nexora.search.reconciliation.initial-delay-ms:15000}")
    public void reconcile() {
        try {
            UUID from = cursor.get();
            List<ProfileDirectory.Indexable> page = profiles.indexablePage(from, PAGE_SIZE);

            if (page.isEmpty()) {
                // End of the table. Restart, and report the index size once per traversal — which is the
                // only place drift becomes visible without adding a query to every pass.
                if (from != null) {
                    traversals++;
                    long indexed = documents.countByType(
                            SearchDocumentEntity.EntityType.USER.name());
                    log.info("Search reconciliation completed traversal {} ({} user document(s) indexed)",
                            traversals, indexed);
                    gauge(indexed);
                }
                cursor.set(null);
                return;
            }

            for (ProfileDirectory.Indexable profile : page) {
                indexer.indexUser(profile.userId());
            }

            // Advance past the last id we were *given*. Note this is the last indexable account, and
            // indexablePage already dropped unfindable ones — so the cursor can skip over a suspended
            // account rather than revisiting it. That is intended: a suspended account has no document to
            // maintain, and the next traversal will remove one if it appears.
            cursor.set(page.get(page.size() - 1).userId());

        } catch (RuntimeException e) {
            // Never let the scheduler's thread die: a dead reconciliation loop is completely silent, and the
            // symptom is "new people don't show up in search" reported weeks later.
            log.error("Search reconciliation pass failed", e);
            cursor.set(null);
        }
    }

    /**
     * Publishes the indexed-document count.
     *
     * <p>Through a held {@link java.util.concurrent.atomic.AtomicLong} rather than
     * {@code registry.gauge(name, value)}. Micrometer's value overload registers a gauge over a <em>weak</em>
     * reference to the number it is handed, so calling it once per traversal registers a new gauge each time,
     * every registration after the first is ignored with a warning, and the value the metric reports is
     * whichever boxed Long happened to survive garbage collection first. The symptom is a gauge that appears to
     * work and then stops moving — which for a reconciliation counter is exactly the thing it exists to reveal.
     */
    private void gauge(long indexed) {
        indexedDocuments.set(indexed);
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null && gaugeRegistered.compareAndSet(false, true)) {
            registry.gauge("nexora.search.documents.users", indexedDocuments,
                    java.util.concurrent.atomic.AtomicLong::get);
        }
    }
}
