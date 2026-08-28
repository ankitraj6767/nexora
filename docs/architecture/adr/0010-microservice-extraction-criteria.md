# ADR 0010 — When a module may become a service

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Distributed Systems Architect, Engineering Lead, DevOps/SRE Engineer

## Context

ADR 0001 chose a modular monolith and pre-planned extraction. Without a written bar, extraction
happens for the wrong reasons: a conference talk, a resume, a team that wants its own deploy, or a
vague sense that "this should be a service". Each unjustified split adds a network boundary, a
partial-failure mode, a versioned contract, a pipeline, and a dashboard — permanently.

## Decision

A module becomes a service only when **at least two** of the seven justifications hold, **and** all
six readiness criteria are met, **and** the cost is written down and accepted.

### Justifications (need ≥ 2, with evidence)

| #   | Justification                         | Evidence required                                                                                                                                                 |
| --- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Independent scaling**               | The module's resource driver diverges from the API's by more than 5× (e.g. media is CPU-bound in 2-minute bursts while the API is latency-bound). Show the metric |
| 2   | **Different reliability requirement** | The module may be down while the platform is up, or must stay up while the platform degrades. Show the SLO difference                                             |
| 3   | **Very different workload shape**     | Long-running, memory-heavy, or GPU work that cannot share a JVM with request threads                                                                              |
| 4   | **Organisational ownership**          | A dedicated team owns it end to end, with its own on-call. Not "a team would like to"                                                                             |
| 5   | **Deployment velocity**               | Its releases are blocked by unrelated modules more than once a week, measured over a quarter                                                                      |
| 6   | **Technology requirement**            | It genuinely needs a different runtime (a Python scoring service, a Rust transcoder)                                                                              |
| 7   | **Measured performance bottleneck**   | A profiled bottleneck that in-process optimisation cannot fix. Steps 1–7 of `SCALING_STRATEGY.md` §1 must be exhausted first                                      |

**Explicitly not justifications:** "microservices scale", "it's cleaner", team preference,
a hiring pitch, an unmeasured fear of the monolith, or a desire for an independent repository.

### Readiness criteria (need all 6)

Per `MODULE_BOUNDARIES.md` §6: no inbound dependency except through `api`; no cross-module FK;
every cross-module read is an `api` call or an event-built read model; tables cleanly separable by
prefix; `api` interfaces are network-shaped (records only, no `Stream`, no lazy proxy); events
versioned with golden fixtures.

### Cost that must be written down and accepted

| Cost                                            | Typical magnitude                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------ |
| Network hop on every previously-in-process call | +2–15 ms p99 per hop, plus a new timeout, retry, and circuit-breaker decision  |
| New partial-failure mode                        | The caller must have a documented degradation path. Design it before the split |
| Distributed transaction loss                    | Any operation spanning the boundary becomes a saga with compensations          |
| Contract versioning                             | The `api` interface becomes a wire contract with a deprecation policy          |
| Operational surface                             | Pipeline, image, dashboards, alerts, on-call runbook, secret rotation          |
| Debugging                                       | A trace spanning two services instead of one stack trace                       |
| Local development                               | One more process for everyone                                                  |
| Money                                           | Roughly $80–200/month minimum per service at our scale                         |

## Extraction order and current status

| Module                                       | Justifications met                                                    | Ready                                        | Verdict                                                                                                                                                                                                                                                                         |
| -------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `media`                                      | 1 (ffmpeg CPU bursts vs request latency), 3 (2-minute sandboxed jobs) | Yes                                          | **First candidate.** No inbound synchronous dependency; already isolated in `nexora-workers`. Extract when media backlog p95 > 5 min at the worker pool ceiling                                                                                                                 |
| `search`                                     | 1, 6 (OpenSearch-adjacent)                                            | Yes                                          | Second. Extract with the OpenSearch migration, not before                                                                                                                                                                                                                       |
| `notifications`                              | 1, 2 (may be degraded while the platform is fine)                     | Yes                                          | Third                                                                                                                                                                                                                                                                           |
| `messaging`                                  | 1, 2                                                                  | Yes                                          | Fourth. Already deployed separately for realtime, so half-extracted in practice                                                                                                                                                                                                 |
| `feed`                                       | 1, 7 (potentially)                                                    | Nearly — needs a batch `PostBatchQuery` port | Fifth                                                                                                                                                                                                                                                                           |
| `moderation` + `security`                    | 4 (if a dedicated T&S engineering team exists)                        | Nearly — they share the audit table          | Extract as a pair, never separately                                                                                                                                                                                                                                             |
| `identity`, `auth`, `privacy`, `socialgraph` | —                                                                     | —                                            | **Do not extract.** These are the authorization core. Splitting them puts a network boundary in the middle of every privacy decision, and a partial failure there means either failing closed (an outage) or failing open (a breach). This is a deliberate, permanent exception |
| Everything else                              | —                                                                     | —                                            | No justification                                                                                                                                                                                                                                                                |

## Process

1. Write an ADR naming the justifications with evidence, the readiness check output, and the accepted
   costs.
2. **Strangler, not big-bang.** Deploy the module as a service that the monolith calls through the
   same `api` interface, behind a feature flag, with the in-process implementation as the fallback.
3. Dual-run and diff for a full release cycle.
4. Flip the flag per-percentage. Keep the fallback for one more release.
5. Delete the in-process implementation only after a clean release.
6. Add the service to the runbooks, dashboards, on-call rota, and threat model **before** step 4.

Rollback is the flag. If a split cannot be rolled back by a flag, it was not done as a strangler and
should be reverted.

## Consequences

**Positive.** Extraction becomes a boring, evidence-driven engineering decision instead of an
architecture debate. The bar is high enough that we will not accumulate services we cannot operate.
The strangler process means every split is reversible until the last step.

**Negative.** Some engineers will find the bar frustrating. Genuinely warranted splits take a little
longer because evidence must be gathered first. We accept both.

## Revisit when

The team passes roughly 25 engineers with clear domain ownership, at which point justification 4
starts to hold more often and this bar should be re-read rather than assumed.
