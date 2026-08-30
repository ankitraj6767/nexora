package com.nexora.featureflags.api;

import java.util.Map;

/**
 * How every other module asks whether a feature is on.
 *
 * <h2>The contract that matters: this never throws and never fails a request</h2>
 * A flag lookup sits in front of a feature, so a failure here would take down the feature it is supposed
 * to be able to turn off — which is precisely backwards. Every method returns a boolean, and on any
 * failure (database down, cache down, malformed row) the answer is the <b>documented default</b> rather
 * than an exception.
 *
 * <p>The defaults are asymmetric on purpose:
 *
 * <ul>
 *   <li>{@link #isEnabled} defaults to <b>false</b>. An unknown or unreadable flag means the feature stays
 *       off, so a typo in a call site cannot enable something and a database blip cannot launch a
 *       half-finished feature to everybody.</li>
 *   <li>{@link #isSubsystemAvailable} defaults to <b>true</b>. A kill switch that cannot be read must not
 *       take the subsystem down with it — if the flag store is unreachable, search should keep working,
 *       not stop because we could not confirm it was allowed to run.</li>
 * </ul>
 *
 * <p>Getting that pair the wrong way round is the failure mode worth naming: a kill switch defaulting to
 * closed turns one unavailable table into a total outage, and a release flag defaulting to open ships
 * unfinished work.
 *
 * <h2>What this is not</h2>
 * Not an authorization mechanism. A flag decides whether a feature <em>exists</em> for a caller; whether
 * they may <em>perform</em> an action is {@code @RequiresPermission} and the {@code Guard} SPI, which
 * {@code EndpointAuthorizationCoverage} can see and enforce at boot. {@link FlagType#PERMISSION} exists to
 * mark the flags that have drifted into doing the latter so they can be migrated back.
 */
public interface FeatureFlags {

    /**
     * Whether a feature is on for this caller.
     *
     * <p>Defaults to false on any failure. Use for anything that gates a product surface.
     */
    boolean isEnabled(String flagKey, EvaluationContext context);

    /**
     * Whether a feature is on for the caller of the current request.
     *
     * <p>Builds the context from {@code CurrentPrincipal} and {@code RequestContext}. Outside a request —
     * in a worker — this sees no principal and no headers, so a percentage rollout evaluates to false and
     * only a fully-rolled-out or rule-matched flag is on. A worker that needs a per-account answer must
     * pass an explicit context.
     */
    boolean isEnabled(String flagKey);

    /**
     * Whether a subsystem guarded by a kill switch may run.
     *
     * <p>Defaults to <b>true</b>, unlike {@link #isEnabled}. See the class javadoc: a kill switch we cannot
     * read must not take the subsystem down.
     *
     * <p>Ignores targeting and percentage entirely and reads only the master switch, because an incident
     * response has to be "off for everybody, now" — a partially-pulled kill switch is not one.
     */
    boolean isSubsystemAvailable(String killSwitchKey);

    /**
     * Every flag resolved for this caller, for a client to fetch in one call.
     *
     * <p>A map rather than a list of enabled keys, so a client can distinguish "off" from "this build does
     * not know about that flag" — the two need different handling, because the second means the client is
     * stale.
     *
     * <p>Returns an empty map on failure rather than throwing, which a client must treat as "no features
     * beyond the defaults compiled in".
     */
    Map<String, Boolean> resolveAll(EvaluationContext context);
}
