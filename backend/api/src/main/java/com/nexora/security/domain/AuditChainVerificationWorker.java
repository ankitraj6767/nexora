package com.nexora.security.domain;

import com.nexora.admin.api.AdminAuditTrail;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Verifies the audit hash chain on a schedule, and makes the result alertable.
 *
 * <h2>Why a worker when the endpoint already exists</h2>
 * {@code POST /api/v1/admin/audit/verify} walks the chain correctly and is covered by
 * {@code scripts/smoke-admin.sh}, which proves it by tampering with a real row. What it is not, is a control:
 * it is a button. Tamper-evidence that only reports when somebody thinks to ask produces no evidence at all in
 * the case it exists for, because the person who altered the row is not going to press it and nobody else has a
 * reason to.
 *
 * <p>{@code TODO.md} recorded this as "a tamper-evidence mechanism nobody invokes is the state this whole entry
 * was previously describing". This is the scheduled invoker.
 *
 * <h2>What a green result means, stated here because it is easy to over-read</h2>
 * A pass proves no row was altered or removed <em>in place</em> without also rewriting every later row in its
 * shard. Rows removed from the <b>end</b> of a shard are detected only against the seals {@code AuditArchiveSealer}
 * ships to the off-account Object Lock bucket (enabled by {@code nexora.audit.archive.enabled});
 * {@link AdminAuditTrail.ChainVerification#headProtected()} says whether that anchor was in force and checked, and
 * this worker logs it alongside a pass rather than announcing an unqualified success.
 *
 * <h2>Two metrics, and the second one is the one that matters</h2>
 * A gauge for the verdict is the obvious instrument and is not sufficient on its own: a worker that stops running
 * leaves its gauge at the last value it published, so a broken verifier reports "intact" for ever. The
 * {@code last-success age} gauge is what makes that detectable — it climbs when nothing runs, so one alert covers
 * both "the chain is broken" and "nothing is checking the chain". Those are different incidents with the same
 * remedy: look now.
 *
 * <h2>Unwindowed, deliberately</h2>
 * {@code verifyChain(null, null)} anchors at genesis. A windowed verification has to trust its first row, because
 * starting mid-chain means the correct predecessor hash is whatever the previous row claims it is — so a window
 * is exactly the wrong shape for a scheduled integrity check, which is the run that must not be fooled. The cost
 * is a SHA-256 per row per day; the audit log is low-volume by construction, and when it stops being so the fix
 * is a verified checkpoint rather than a window.
 */
@Component
@ConditionalOnProperty(name = "nexora.security.audit-chain-verification.enabled", matchIfMissing = true)
public class AuditChainVerificationWorker {

    private static final Logger log = LoggerFactory.getLogger(AuditChainVerificationWorker.class);

    private final AdminAuditTrail audit;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    /**
     * When the last verification passed, as epoch seconds; zero until one has.
     *
     * <p>Zero rather than "now at startup", which would be the friendlier default and would also mean a
     * deployment whose verifier has never succeeded reports a healthy age. The age gauge below turns zero into a
     * very large number, which is the correct signal for "this has never been checked".
     */
    private final AtomicLong lastSuccessEpochSecond = new AtomicLong(0);

    /** 1 when the last completed run found the chain intact, 0 when it found a break, -1 before any run. */
    private final AtomicLong lastVerdict = new AtomicLong(-1);

    public AuditChainVerificationWorker(AdminAuditTrail audit,
                                        Clock clock,
                                        ObjectProvider<MeterRegistry> meters) {
        this.audit = audit;
        this.clock = clock;
        this.meters = meters;
    }

    /**
     * Walks the chain.
     *
     * <p>Daily, offset well past startup so a rolling deploy does not have every instance verify at once. Running
     * concurrently on two instances is harmless — it is a read — but pointless, and the offset makes it unlikely
     * rather than relying on a lock for something that does not need one.
     */
    @Scheduled(fixedDelayString = "${nexora.security.audit-chain-verification.interval-ms:86400000}",
            initialDelayString = "${nexora.security.audit-chain-verification.initial-delay-ms:300000}")
    public void verify() {
        Instant startedAt = clock.instant();
        AdminAuditTrail.ChainVerification result;
        try {
            result = audit.verifyChain(null, null);
        } catch (RuntimeException e) {
            // A verification that could not run is not a pass, and must not be recorded as one. The last-success
            // age keeps climbing, which is what raises the alert.
            log.error("The audit chain verification could not complete. Until it does, nothing is checking the "
                      + "audit log for tampering.", e);
            count("error");
            return;
        }

        long duration = Duration.between(startedAt, clock.instant()).toMillis();

        if (result.intact()) {
            lastVerdict.set(1);
            lastSuccessEpochSecond.set(clock.instant().getEpochSecond());
            count("intact");

            // Info, not debug. A daily line is not noise and it is the record that the control ran; the
            // headProtected qualifier travels with it so a log reader does not take this as a stronger
            // statement than it is.
            log.info("Audit chain verified: {} row(s) across {} shard(s) in {} ms, "
                     + "no breaks. headProtected={} archiveEnabled={} archiveCrossChecked={}{}",
                    result.rowsChecked(), result.shardsChecked(), duration, result.headProtected(),
                    result.archiveEnabled(), result.archiveCrossChecked(),
                    result.archiveEnabled() ? "" : " — end-truncation is undetectable while the off-account "
                            + "archive is disabled (nexora.audit.archive.enabled).");

            if (result.rowsChecked() == 0) {
                // A pass over nothing is not evidence, and on a running deployment it means the audit log is
                // empty — which for a system where every privileged action writes one is itself a finding.
                log.warn("The audit chain verification examined 0 rows. Either nothing privileged has happened "
                         + "yet, or the trail is not being written.");
            }
            return;
        }

        lastVerdict.set(0);
        count("broken");

        // Error, with every break named. This is the one log line in the system that means somebody may have
        // rewritten history, so it carries the shard and the row rather than a count — an alert that says "the
        // chain is broken" and makes the responder go and find out where is an alert that delays the response.
        log.error("AUDIT CHAIN BROKEN. {} break(s) found across {} shard(s) after {} row(s). "
                  + "Treat as a suspected compromise of the audit trail: do not let anything overwrite the "
                  + "affected rows, and follow the audit-integrity runbook. Breaks: {}",
                result.breaks().size(), result.shardsChecked(), result.rowsChecked(), result.breaks());
    }

    /**
     * Registers the gauges once, at startup.
     *
     * <p>Eagerly rather than lazily inside {@link #verify}, so the series exist before the first run. A gauge that
     * only appears after the first successful verification cannot be alerted on for "has never run", which is the
     * state a fresh or broken deployment is in and the one most worth catching.
     *
     * <p>{@code @PostConstruct} rather than the constructor, and not for style: registering a gauge hands
     * Micrometer a lambda closing over {@code this}, which is a reference escaping before construction finishes.
     * The compiler flags it, and it is a real hazard here — the gauge lambdas read {@link #lastVerdict} and
     * {@link #clock}, so a registry that sampled during construction could observe null fields.
     *
     * <p>{@link ObjectProvider} because {@code MeterRegistry} is absent in slice tests and in any deployment with
     * metrics switched off. The verification itself must not depend on the registry being there.
     */
    @jakarta.annotation.PostConstruct
    void registerGauges() {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry == null) {
            return;
        }

        registry.gauge("nexora.security.audit_chain.intact", this,
                worker -> worker.lastVerdict.get());

        // Seconds since the last pass. Climbs when the worker stops running, which is what makes a stalled
        // verifier distinguishable from a healthy one — a verdict gauge alone would sit at "intact" for ever.
        registry.gauge("nexora.security.audit_chain.last_success_age_seconds", this, worker -> {
            long last = worker.lastSuccessEpochSecond.get();
            if (last == 0) {
                // Never verified. A large finite number rather than NaN or zero: NaN is dropped by most alert
                // expressions and zero reads as "verified a moment ago", which is the opposite of the truth.
                return Duration.ofDays(3650).toSeconds();
            }
            return Math.max(0, worker.clock.instant().getEpochSecond() - last);
        });
    }

    private void count(String outcome) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter("nexora.security.audit_chain.verifications", "outcome", outcome).increment();
        }
    }
}
